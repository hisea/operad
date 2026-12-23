/**
 * This computer's server, as the Native Shell app reaches it: the app never
 * starts `operad serve`. When no server answers it asks the person once, then
 * registers the server as the person's service with `operad serve install`,
 * and waits until it answers. Everything outside the app (the files, the
 * command, the keychain, the person, time) comes in through `ServicePorts`, so
 * this module runs under bun:test as it runs in the app.
 */
import { OperadApiError, operadClient } from "../api/operad-api";
import { messageOf } from "./host";
import { serverFetch, type Fetch } from "./request";

/** The name of the token this app makes for itself on this computer's server. */
export const LOCAL_CLIENT = "operad desktop";

/** How often, and how far apart, a started server is asked whether it answers: 10 seconds in all. */
export const START_TRIES = 200;
export const START_GAP_MS = 50;
/** The longest a yes is waited on: more than the install and token commands (`OPERAD_TIMEOUT_MS`) and the tries after the install. */
export const START_LIMIT_MS = 270_000;

/** The origin the home's running server answers on, from its `serve.json`. */
export function runFileOrigin(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return undefined;
    const url: unknown = Reflect.get(value, "url");
    return typeof url === "string" ? new URL(url).origin : undefined;
  } catch {
    return undefined;
  }
}

/** What `operad` printed and how it ended. */
export interface CommandResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** The keychain the app uses (`nsh-keychain`, under its own service and each server's address). */
export interface Keychain {
  get(server: string): Promise<string | null>;
  set(server: string, token: string): Promise<void>;
  delete(server: string): Promise<void>;
}

/** How a token the app made is stored: whoever gives it decides whether it still is, and keeps it apart from other writes. */
export type KeepToken = (server: string, token: string) => Promise<unknown>;

export interface ServicePorts {
  /** The text of the server home's `serve.json`, undefined when there is none. */
  readonly readServeFile: () => Promise<string | undefined>;
  /**
   * Runs `operad` with `args`, found in the PATH's absolute folders, in the
   * person's home folder; undefined when none of them has it.
   */
  readonly operad: (args: readonly string[]) => Promise<CommandResult | undefined>;
  /** Asks the person whether to register the server here; true for yes. */
  readonly ask: () => Promise<boolean>;
  readonly keychain: Keychain;
  readonly fetch: Fetch;
  /** Waits `ms` on the app's clock. */
  readonly wait: (ms: number) => Promise<void>;
  /**
   * The server the app carries, made ready before anything is asked
   * (`./bundled.ts`); absent, or undefined, when it carries none.
   */
  readonly bundled?: () => Promise<{ readonly service: "none" | "app" | "other"; readonly restarted: boolean } | undefined>;
}

export type LocalResult =
  | { readonly state: "running"; readonly url: string; readonly token: string }
  /** No server answers and the person did not want one registered here. */
  | { readonly state: "declined" }
  | { readonly state: "failed"; readonly message: string };

/** The origin of the server that answers now, from `serve.json`; undefined when none does. */
export async function answeringServer(ports: Pick<ServicePorts, "readServeFile" | "fetch">): Promise<string | undefined> {
  const origin = runFileOrigin(await ports.readServeFile().catch(() => undefined));
  if (origin === undefined) return undefined;
  try {
    // Any answer counts: without a token the server says 401. No token is sent.
    await ports.fetch(`${origin}/v1/projects`, { method: "GET", redirect: "manual" });
    return origin;
  } catch {
    return undefined;
  }
}

/** The last lines `operad` wrote, for the reason it failed. */
function lastLines(text: string): string {
  const lines = text.trim().split("\n").filter((line) => line.trim() !== "");
  return lines.slice(-3).join(" ").trim();
}

/** Whether the server takes `token`: false only when it says 401. */
async function takes(url: string, token: string, fetchImpl: Fetch): Promise<boolean> {
  try {
    await operadClient({ baseUrl: url, token, fetch: serverFetch(url, fetchImpl) }).listProjects();
    return true;
  } catch (error) {
    return !(error instanceof OperadApiError && error.status === 401);
  }
}

/** Where a start stands, and so what is said when it takes too long. */
type Stage = "install" | "answer" | "token";

const TOO_LONG: Readonly<Record<Stage, string>> = {
  install: "the server could not start",
  answer: "the server started but does not answer",
  token: "the app's token could not be made: no token",
};

/** The app's token for the server at `url`: the one in the keychain, or one made now and kept once the server takes it. */
async function withToken(ports: ServicePorts, url: string, keep: KeepToken | undefined, expired: () => boolean = () => false): Promise<LocalResult> {
  const stopped = (): LocalResult => ({ state: "failed", message: TOO_LONG.token });
  const kept = await ports.keychain.get(url).catch(() => null);
  if (expired()) return stopped();
  if (kept !== null && (await takes(url, kept, ports.fetch))) {
    if (expired()) return stopped();
    return { state: "running", url, token: kept };
  }
  if (expired()) return stopped();

  let made: CommandResult | undefined;
  try {
    made = await ports.operad(["serve", "token", "--client", LOCAL_CLIENT]);
  } catch (error) {
    return { state: "failed", message: `the app's token could not be made: ${messageOf(error)}` };
  }
  if (expired()) return stopped();
  if (made === undefined) {
    return { state: "failed", message: "operad is not installed on this computer, so the app cannot make its token" };
  }
  const token = made.stdout.trim();
  if (made.code !== 0 || token === "") {
    return { state: "failed", message: `the app's token could not be made: ${made.stderr.trim() || "no token"}` };
  }
  if (!(await takes(url, token, ports.fetch))) {
    if (expired()) return stopped();
    return { state: "failed", message: "the app's token could not be made: the server refused it" };
  }
  if (expired()) return stopped();
  try {
    if (keep !== undefined) await keep(url, token);
    else {
      await ports.keychain.set(url, token);
      if (expired()) {
        await ports.keychain.delete(url).catch(() => undefined);
        return stopped();
      }
    }
  } catch (error) {
    return { state: "failed", message: messageOf(error) };
  }
  return { state: "running", url, token };
}

/** Registers the service, waits until it answers and takes the app's token; `at` is told how far it is. */
async function register(ports: ServicePorts, keep: KeepToken | undefined, at: (stage: Stage) => void, expired: () => boolean): Promise<LocalResult> {
  let installed: CommandResult | undefined;
  try {
    installed = await ports.operad(["serve", "install"]);
  } catch (error) {
    return { state: "failed", message: `the server could not start: ${messageOf(error)}` };
  }
  if (expired()) return { state: "failed", message: TOO_LONG.install };
  if (installed === undefined) {
    return { state: "failed", message: "operad is not installed on this computer, and no server answers" };
  }
  if (installed.code !== 0) {
    const tail = lastLines(installed.stderr);
    return { state: "failed", message: `the server could not start${tail === "" ? "" : `: ${tail}`}` };
  }
  at("answer");
  let url: string | undefined;
  for (let attempt = 0; attempt < START_TRIES && url === undefined; attempt += 1) {
    await ports.wait(START_GAP_MS);
    if (expired()) return { state: "failed", message: TOO_LONG.answer };
    url = await answeringServer(ports);
    if (expired()) return { state: "failed", message: TOO_LONG.answer };
  }
  if (url === undefined) return { state: "failed", message: TOO_LONG.answer };
  if (expired()) return { state: "failed", message: TOO_LONG.answer };
  at("token");
  return withToken(ports, url, keep, expired);
}

/**
 * This computer's server with the app's token. When none answers: asks the
 * person when `ask` is true (else counts it as declined), registers the
 * service with `operad serve install` and waits for an answer, no longer than
 * `START_LIMIT_MS` from the yes. Then reads the app's token from the keychain,
 * or makes one with `operad serve token --client` and keeps it once the server
 * takes it.
 */
export async function ensureService(ports: ServicePorts, options: { readonly ask: boolean; readonly keep?: KeepToken }): Promise<LocalResult> {
  const here = await ports.bundled?.();
  let url = await answeringServer(ports);
  // A service just started on a newer server is given the time a new one gets.
  for (let attempt = 0; here?.restarted === true && attempt < START_TRIES && url === undefined; attempt += 1) {
    await ports.wait(START_GAP_MS);
    url = await answeringServer(ports);
  }
  if (url !== undefined) return withToken(ports, url, options.keep);
  // A service that runs from somewhere else is never replaced by the app's.
  if (here?.service === "other" || !options.ask) return { state: "declined" };
  // The system checks a new program the first time it runs, which takes most of a second: the copy's Bun is run
  // once beside the question, with a command line that only says how it is used.
  if (here !== undefined) void ports.operad([]).catch(() => undefined);
  if (!(await ports.ask())) return { state: "declined" };
  let stage: Stage = "install";
  let over = false;
  return Promise.race([
    register(ports, options.keep, (next) => {
      if (!over) stage = next;
    }, () => over),
    ports.wait(START_LIMIT_MS).then((): LocalResult => {
      over = true;
      return { state: "failed", message: TOO_LONG[stage] };
    }),
  ]);
}

/** The server's home, as `operad` finds it: `OPERAD_HOME`, else `.operad` in the person's home folder. */
export function serverHome(given: string | undefined, home: string, platform: string): string {
  if (given !== undefined && given !== "") return given;
  return `${home}${platform === "windows" ? "\\" : "/"}.operad`;
}
