/**
 * The Native Shell app's connection to one server: the saved choice, pairing,
 * and the generated client for the server in use. Only the generated client
 * forms requests, through `serverFetch`, so the token goes only to the
 * paired server's origin under `/v1/`. A token is kept in the keychain only
 * after the server takes it.
 */
import { OperadApiError, operadClient, type OperadClient } from "../api/operad-api";
import { needsHttps, type PlainHttpRule } from "./address";
import { messageOf, type Choice, type PairInput, type ServerState } from "./host";
import { readPairing, tokensOf, withoutTokens } from "./pairing";
import { serverFetch, type Fetch } from "./request";
import type { Keychain, LocalResult } from "./service";
import { WORDS } from "./words";

export interface SessionPorts {
  /** The saved choice of server. */
  readonly readChoice: () => Promise<Choice>;
  readonly writeChoice: (choice: Choice) => Promise<void>;
  readonly keychain: Keychain;
  /** This computer's server with the app's token (`ensureService`); `ask` says whether the person may be asked. */
  readonly local: (ask: boolean) => Promise<LocalResult>;
  readonly fetch: Fetch;
  /** What this app takes in plain HTTP beyond the shared rule; nothing when left out. */
  readonly plainHttp?: PlainHttpRule;
}

interface Target {
  readonly url: string;
  readonly token: string;
}

/** The line the pairing page shows for a state, in the language in use; undefined when it has none. */
export function problemOf(state: ServerState | undefined): string | undefined {
  if (state === undefined || state.state === "running") return undefined;
  return state.state === "unpaired" && state.plainHttp === true ? WORDS.plainHttp : state.message;
}

export class Session {
  private target: Target | undefined;

  constructor(private readonly ports: SessionPorts) {}

  /** The generated client for the server in use, undefined when there is none. */
  client(): OperadClient | undefined {
    const target = this.target;
    if (target === undefined) return undefined;
    return operadClient({ baseUrl: target.url, token: target.token, fetch: serverFetch(target.url, this.ports.fetch, this.ports.plainHttp) });
  }

  /** The server the app is saved as paired with (an address and a token), read without any network; undefined when there is none. */
  async saved(): Promise<string | undefined> {
    const choice = await this.ports.readChoice();
    if (choice.kind !== "remote" || needsHttps(choice.address, this.ports.plainHttp)) return undefined;
    const token = await this.ports.keychain.get(choice.address).catch(() => null);
    return token === null ? undefined : choice.address;
  }

  /** Connects to the saved choice; `ask` lets it ask about this computer's server; `signal` ends the request that looks at the server. */
  async start(ask: boolean, signal?: AbortSignal): Promise<ServerState> {
    const choice = await this.ports.readChoice();
    if (choice.kind === "local") return this.connectLocal(ask);
    // Saved before the rule: nothing is sent to it.
    if (needsHttps(choice.address, this.ports.plainHttp)) {
      this.target = undefined;
      return { state: "unpaired", address: choice.address, plainHttp: true };
    }
    const token = await this.ports.keychain.get(choice.address).catch(() => null);
    if (token === null) {
      this.target = undefined;
      return { state: "unpaired", address: choice.address };
    }
    const checked = await this.check({ url: choice.address, token }, signal);
    this.target = checked.state === "running" ? { url: choice.address, token } : undefined;
    return checked;
  }

  /** Uses this computer's server, registering it when none answers, and forgets another server's token. */
  async useLocal(): Promise<ServerState> {
    const previous = await this.ports.readChoice();
    const state = await this.connectLocal(true);
    if (state.state === "running") {
      if (previous.kind === "remote") await this.ports.keychain.delete(previous.address).catch(() => undefined);
      await this.ports.writeChoice({ kind: "local" });
    }
    return state;
  }

  /** Pairs from a pairing link, or an address and a token; keeps the token only once the server takes it. */
  async pair(input: PairInput): Promise<ServerState> {
    const secrets = tokensOf(input);
    let pairing: Target;
    try {
      pairing = readPairing(input, this.ports.plainHttp);
    } catch (error) {
      return { state: "failed", message: withoutTokens(messageOf(error), secrets) };
    }
    const checked = await this.check(pairing);
    if (checked.state === "unpaired" && checked.message !== undefined) return { ...checked, message: withoutTokens(checked.message, secrets) };
    if (checked.state === "failed") return { ...checked, message: withoutTokens(checked.message, secrets) };
    if (checked.state !== "running") return checked;
    try {
      await this.ports.keychain.set(pairing.url, pairing.token);
    } catch (error) {
      return { state: "failed", message: withoutTokens(messageOf(error), secrets) };
    }
    const previous = await this.ports.readChoice();
    await this.ports.writeChoice({ kind: "remote", address: pairing.url });
    if (previous.kind === "remote" && previous.address !== pairing.url) {
      await this.ports.keychain.delete(previous.address).catch(() => undefined);
    }
    this.target = pairing;
    return checked;
  }

  private async check(target: Target, signal?: AbortSignal): Promise<ServerState> {
    const send: Fetch = signal === undefined ? this.ports.fetch : (url, init) => this.ports.fetch(url, { ...init, signal });
    try {
      await operadClient({ baseUrl: target.url, token: target.token, fetch: serverFetch(target.url, send, this.ports.plainHttp) }).listProjects();
      return { state: "running", kind: "remote", url: target.url };
    } catch (error) {
      if (error instanceof OperadApiError && error.status === 401) {
        return { state: "unpaired", address: target.url, message: error.message };
      }
      return { state: "failed", message: `${target.url} does not answer: ${messageOf(error)}` };
    }
  }

  private async connectLocal(ask: boolean): Promise<ServerState> {
    const local = await this.ports.local(ask);
    if (local.state === "running") {
      this.target = { url: local.url, token: local.token };
      return { state: "running", kind: "local", url: local.url };
    }
    this.target = undefined;
    if (local.state === "declined") return { state: "unpaired" };
    return local;
  }
}
