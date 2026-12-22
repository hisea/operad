/**
 * The Native Shell app's connection to one server: the saved choice, pairing,
 * and the generated client for the server in use. Only the generated client
 * forms requests, through `serverFetch`, so the token goes only to the
 * paired server's origin under `/v1/`. A token is kept in the keychain only
 * after the server takes it.
 *
 * The newest of `start`, `useLocal` and `pair` wins, whichever answers first:
 * each takes a number, and one that is no longer the newest answers undefined,
 * which is not shown, and saves nothing it has not begun to save. One that has
 * begun is taken back only when a newer action chose another server or a part of
 * it could not be saved; else it saves all of it. The token of the server chosen
 * before is forgotten last, so a stop after any part leaves a choice with its
 * token, and at most one token too many. `useLocal` chooses this computer and `pair` the address it
 * could read; `start` chooses nothing.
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
  /** Where a token that had to be left is told; the app's output when left out. */
  readonly log?: (line: string) => void;
}

interface Target {
  readonly url: string;
  readonly token: string;
}

/** The server `useLocal` chooses: no address reads as this. */
const THIS_COMPUTER = "local";

/** One `start`, `useLocal` or `pair`. */
interface Action {
  /** Whether no action started after it. */
  readonly newest: () => boolean;
  /** Whether a newer action chose a server other than the one this one saves. */
  readonly overruled: () => boolean;
  /** Ends its request once it is not the newest. */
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
  /** The newest choice of a server, and the number of the action that made it. */
  private chosen: { readonly turn: number; readonly server: string } | undefined;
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
    const action = this.next(undefined, signal);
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
    const action = this.next(THIS_COMPUTER);
    const local = await this.connectLocal(true, action);
    if (local === undefined) return undefined;
    return this.settle(action, local, async () => {
      if (local.state.state !== "running") return [];
      const previous = await this.ports.readChoice();
      const forget = previous.kind === "remote" ? [this.forget(previous.address)] : [];
      return [this.choice({ kind: "local" }), ...forget];
    });
  }

  /** Pairs from a pairing link, or an address and a token; keeps the token only once the server takes it. */
  async pair(input: PairInput): Promise<ServerState | undefined> {
    const secrets = tokensOf(input);
    let pairing: Target;
    try {
      pairing = readPairing(input, this.ports.plainHttp);
    } catch (error) {
      // Still the newest action, so an older one is not shown; but no server is chosen.
      this.next();
      return { state: "failed", message: withoutTokens(messageOf(error), secrets) };
    }
    const action = this.next(pairing.url);
    const checked = await this.check(pairing, action.signal);
    if (!action.newest()) return undefined;
    if (checked.state === "unpaired" && checked.message !== undefined) return { ...checked, message: withoutTokens(checked.message, secrets) };
    if (checked.state === "failed") return { ...checked, message: withoutTokens(checked.message, secrets) };
    if (checked.state !== "running") return checked;
    try {
      return await this.write(async () => {
        const previous = await this.ports.readChoice();
        const forget = previous.kind === "remote" && previous.address !== pairing.url ? [this.forget(previous.address)] : [];
        const changes = [this.token(pairing.url, pairing.token), this.choice({ kind: "remote", address: pairing.url }), ...forget];
        await this.change(action, changes);
        if (!action.newest()) return undefined;
        this.target = pairing;
        return checked;
      });
    } catch (error) {
      return action.newest() ? { state: "failed", message: withoutTokens(messageOf(error), secrets) } : undefined;
    }
  }

  /**
   * Starts an action: it is the newest until the next one starts, which ends its request. `choice` is the server it
   * chooses; none for one that chooses nothing, which saves this computer's token only. `outer` ends the request too.
   */
  private next(choice?: string, outer?: AbortSignal): Action {
    this.asking?.abort();
    const controller = new AbortController();
    this.asking = controller;
    if (outer?.aborted === true) controller.abort();
    outer?.addEventListener("abort", () => controller.abort(), { once: true });
    const turn = (this.turn += 1);
    if (choice !== undefined) this.chosen = { turn, server: choice };
    const server = choice ?? THIS_COMPUTER;
    return {
      newest: () => turn === this.turn,
      overruled: () => this.chosen !== undefined && this.chosen.turn > turn && this.chosen.server !== server,
      signal: controller.signal,
    };
  }

  /** Runs `run` once every earlier write has ended, so the writes of two actions never interleave. */
  private write<T>(run: () => Promise<T>): Promise<T> {
    const done = this.writing.then(run);
    this.writing = done.catch(() => undefined);
    return done;
  }

  /**
   * Makes the changes in order, all of them unless one fails or the action is overruled: those made are then taken
   * back, the last first, up to one that cannot be, so the choice never goes back to a server whose token did not.
   * The failure of a change is the one thrown.
   */
  private async change(action: Action, changes: readonly Change[]): Promise<void> {
    const made: (() => Promise<void>)[] = [];
    try {
      for (const next of changes) {
        if (action.overruled()) break;
        made.push(await next());
      }
    } catch (error) {
      await this.takeBack(made);
      throw error;
    }
    if (action.overruled()) await this.takeBack(made);
  }

  private async takeBack(made: readonly (() => Promise<void>)[]): Promise<void> {
    try {
      for (const back of [...made].reverse()) await back();
    } catch {
      // What is saved is whole as it stands: a choice with its token.
    }
  }

  /** Stores a server's token. */
  private token(server: string, token: string): Change {
    return async () => {
      const before = await this.ports.keychain.get(server).catch(() => undefined);
      await this.ports.keychain.set(server, token);
      return async () => {
        // One that could not be read may have been there: taking back does not remove it.
        if (before === null) await this.ports.keychain.delete(server);
        else if (before !== undefined) await this.ports.keychain.set(server, before);
      };
    };
  }

  /** Removes the token of the server chosen before. One that cannot be read could not be put back, so it stays; that, or a failure to remove, is only logged. */
  private forget(server: string): Change {
    return async () => {
      let before: string | null = null;
      try {
        before = await this.ports.keychain.get(server);
        if (before !== null) await this.ports.keychain.delete(server);
      } catch (error) {
        (this.ports.log ?? console.log)(`session: the token of ${server} is left in the keychain: ${messageOf(error)}`);
      }
      return async () => {
        if (before !== null) await this.ports.keychain.set(server, before);
      };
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
   * action overruled at any of them leaves none.
   */
  private settle(action: Action, local: Local, more: () => Promise<readonly Change[]>): Promise<ServerState | undefined> {
    return this.write(async () => {
      try {
        await this.change(action, [...local.store, ...(await more())]);
      } catch (error) {
        if (!action.newest()) return undefined;
        this.target = undefined;
        return { state: "failed", message: messageOf(error) };
      }
      if (!action.newest()) return undefined;
      this.target = local.target;
      return local.state;
    });
  }
}
