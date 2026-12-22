/**
 * The Native Shell app's connection to one server: the saved choice, pairing,
 * and the generated client for the server in use. Only the generated client
 * forms requests, through `serverFetch`, so the token goes only to the
 * paired server's origin under `/v1/`. A token is kept in the keychain only
 * after the server takes it.
 *
 * The newest of `start`, `useLocal` and `pair` wins, whichever answers first:
 * each takes a number, and one that is no longer the newest changes nothing
 * (what it had already saved is taken back) and answers undefined, which is
 * not shown.
 */
import { OperadApiError, operadClient, type OperadClient } from "../api/operad-api";
import { needsHttps, type PlainHttpRule } from "./address";
import { messageOf, type Choice, type PairInput, type ServerState } from "./host";
import { readPairing, tokensOf, withoutTokens } from "./pairing";
import { serverFetch, type Fetch } from "./request";
import type { Keychain, KeepToken, LocalResult } from "./service";
import { WORDS } from "./words";

export interface SessionPorts {
  /** The saved choice of server. */
  readonly readChoice: () => Promise<Choice>;
  readonly writeChoice: (choice: Choice) => Promise<void>;
  readonly keychain: Keychain;
  /** This computer's server with the app's token (`ensureService`); `ask` says whether the person may be asked, `keep` stores a token it made. */
  readonly local: (ask: boolean, keep: KeepToken) => Promise<LocalResult>;
  readonly fetch: Fetch;
  /** What this app takes in plain HTTP beyond the shared rule; nothing when left out. */
  readonly plainHttp?: PlainHttpRule;
}

interface Target {
  readonly url: string;
  readonly token: string;
}

/** One `start`, `useLocal` or `pair`: whether it is still the newest, and the signal that ends its request once it is not. */
interface Action {
  readonly newest: () => boolean;
  readonly signal: AbortSignal;
}

/** A change of what is saved; it answers with the way to take it back. */
type Change = () => Promise<() => Promise<void>>;

/** What this computer's server came to: the state to show, the target that goes with it and the storing of a token made for it. */
interface Local {
  readonly state: ServerState;
  readonly target: Target | undefined;
  readonly store: readonly Change[];
}

/** The line the pairing page shows for a state, in the language in use; undefined when it has none. */
export function problemOf(state: ServerState | undefined): string | undefined {
  if (state === undefined || state.state === "running") return undefined;
  return state.state === "unpaired" && state.plainHttp === true ? WORDS.plainHttp : state.message;
}

export class Session {
  private target: Target | undefined;
  /** The number of the newest action. */
  private turn = 0;
  /** Ends the newest action's request. */
  private asking: AbortController | undefined;
  /** The last write of what is saved: the next one waits for it. */
  private writing: Promise<unknown> = Promise.resolve();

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
  async start(ask: boolean, signal?: AbortSignal): Promise<ServerState | undefined> {
    const action = this.next(signal);
    // Read behind the writes of an earlier action, so a change half made is never what is read.
    const { choice, token } = await this.write(async () => {
      const choice = await this.ports.readChoice();
      if (choice.kind !== "remote" || needsHttps(choice.address, this.ports.plainHttp)) return { choice, token: null };
      return { choice, token: await this.ports.keychain.get(choice.address).catch(() => null) };
    });
    if (!action.newest()) return undefined;
    if (choice.kind === "local") {
      const local = await this.connectLocal(ask, action);
      return local === undefined ? undefined : this.settle(action, local, () => Promise.resolve([]));
    }
    // Saved before the rule: nothing is sent to it.
    if (needsHttps(choice.address, this.ports.plainHttp)) {
      this.target = undefined;
      return { state: "unpaired", address: choice.address, plainHttp: true };
    }
    if (token === null) {
      this.target = undefined;
      return { state: "unpaired", address: choice.address };
    }
    const checked = await this.check({ url: choice.address, token }, action.signal);
    if (!action.newest()) return undefined;
    this.target = checked.state === "running" ? { url: choice.address, token } : undefined;
    return checked;
  }

  /** Uses this computer's server, registering it when none answers, and forgets another server's token. */
  async useLocal(): Promise<ServerState | undefined> {
    const action = this.next();
    const local = await this.connectLocal(true, action);
    if (local === undefined) return undefined;
    return this.settle(action, local, async () => {
      if (local.state.state !== "running") return [];
      const previous = await this.ports.readChoice();
      const forget = previous.kind === "remote" ? [this.token(previous.address, null)] : [];
      return [...forget, this.choice({ kind: "local" })];
    });
  }

  /** Pairs from a pairing link, or an address and a token; keeps the token only once the server takes it. */
  async pair(input: PairInput): Promise<ServerState | undefined> {
    const action = this.next();
    const secrets = tokensOf(input);
    let pairing: Target;
    try {
      pairing = readPairing(input, this.ports.plainHttp);
    } catch (error) {
      return { state: "failed", message: withoutTokens(messageOf(error), secrets) };
    }
    const checked = await this.check(pairing, action.signal);
    if (!action.newest()) return undefined;
    if (checked.state === "unpaired" && checked.message !== undefined) return { ...checked, message: withoutTokens(checked.message, secrets) };
    if (checked.state === "failed") return { ...checked, message: withoutTokens(checked.message, secrets) };
    if (checked.state !== "running") return checked;
    try {
      return await this.write(async () => {
        const previous = await this.ports.readChoice();
        const forget = previous.kind === "remote" && previous.address !== pairing.url ? [this.token(previous.address, null)] : [];
        const changes = [this.token(pairing.url, pairing.token), this.choice({ kind: "remote", address: pairing.url }), ...forget];
        if (!(await this.change(action, changes))) return undefined;
        this.target = pairing;
        return checked;
      });
    } catch (error) {
      return action.newest() ? { state: "failed", message: withoutTokens(messageOf(error), secrets) } : undefined;
    }
  }

  /** Starts an action: it is the newest until the next one starts, which ends its request. `outer` ends the request too. */
  private next(outer?: AbortSignal): Action {
    this.asking?.abort();
    const controller = new AbortController();
    this.asking = controller;
    if (outer?.aborted === true) controller.abort();
    outer?.addEventListener("abort", () => controller.abort(), { once: true });
    const turn = (this.turn += 1);
    return { newest: () => turn === this.turn, signal: controller.signal };
  }

  /** Runs `run` once every earlier write has ended, so the writes of two actions never interleave. */
  private write<T>(run: () => Promise<T>): Promise<T> {
    const done = this.writing.then(run);
    this.writing = done.catch(() => undefined);
    return done;
  }

  /** Makes the changes in order while the action is the newest. False when it is not: those made are then taken back, the last first. */
  private async change(action: Action, changes: readonly Change[]): Promise<boolean> {
    const made: (() => Promise<void>)[] = [];
    try {
      for (const next of changes) {
        if (!action.newest()) break;
        made.push(await next());
      }
    } finally {
      if (!action.newest()) for (const back of made.reverse()) await back().catch(() => undefined);
    }
    return action.newest();
  }

  /** Stores a server's token, or removes it (null; a failure to remove is left). */
  private token(server: string, token: string | null): Change {
    const put = (value: string | null): Promise<void> => (value === null ? this.ports.keychain.delete(server) : this.ports.keychain.set(server, value));
    return async () => {
      const before = await this.ports.keychain.get(server).catch(() => null);
      if (token === null) await put(null).catch(() => undefined);
      else await put(token);
      return () => put(before);
    };
  }

  private choice(next: Choice): Change {
    return async () => {
      const before = await this.ports.readChoice();
      await this.ports.writeChoice(next);
      return () => this.ports.writeChoice(before);
    };
  }

  private async check(target: Target, signal: AbortSignal): Promise<ServerState> {
    const send: Fetch = (url, init) => this.ports.fetch(url, { ...init, signal });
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

  /** This computer's server; undefined when the action is no longer the newest. A token made for it is not stored yet: `settle` does. */
  private async connectLocal(ask: boolean, action: Action): Promise<Local | undefined> {
    const store: Change[] = [];
    const local = await this.ports.local(ask, (server, token) => {
      store.push(this.token(server, token));
      return Promise.resolve();
    });
    if (!action.newest()) return undefined;
    if (local.state === "running") return { state: { state: "running", kind: "local", url: local.url }, target: { url: local.url, token: local.token }, store };
    if (local.state === "declined") return { state: { state: "unpaired" }, target: undefined, store };
    return { state: local, target: undefined, store };
  }

  /**
   * Saves what this computer's server came to, then shows it: the token made for it and `more` in one write, so an
   * action overtaken at any of them leaves none.
   */
  private settle(action: Action, local: Local, more: () => Promise<readonly Change[]>): Promise<ServerState | undefined> {
    return this.write(async () => {
      try {
        if (!(await this.change(action, [...local.store, ...(await more())]))) return undefined;
      } catch (error) {
        if (!action.newest()) return undefined;
        this.target = undefined;
        return { state: "failed", message: messageOf(error) };
      }
      this.target = local.target;
      return local.state;
    });
  }
}
