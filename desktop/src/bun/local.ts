import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { OperadApiError, operadClient } from "../api/operad-api";
import { messageOf } from "../shared/host";
import { run, type Runner } from "./run";
import type { SecretStore } from "./secrets";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** The name of the token this app makes for itself on this computer's server. */
export const LOCAL_CLIENT = "operad desktop";

/** How often, and how far apart, a started server is asked whether it answers. */
export const START_TRIES = 50;
export const START_GAP_MS = 200;

/** The server's home, as `operad` finds it: `OPERAD_HOME`, else `~/.operad-next`. */
export function operadHome(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const given = env["OPERAD_HOME"];
  return resolve(given !== undefined && given !== "" ? given : join(homedir(), ".operad-next"));
}

/** A started `operad serve`, as much as waiting for it needs. */
export interface ServeChild {
  /** Settles with the exit code when the process ends. */
  readonly exited: Promise<number | null>;
}

/** Starts `command` detached, its output appended to `log`; tests pass a fake. */
export type ServeSpawner = (
  command: readonly string[],
  log: string,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
) => ServeChild;

/** Starts the server detached, so it outlives the app. */
export const spawnServe: ServeSpawner = (command, log, env, cwd) => {
  const [program, ...args] = command;
  if (program === undefined) throw new Error("no command to start");
  const fd = openSync(log, "a");
  try {
    const child = spawn(program, args, { cwd, env: { ...env }, detached: true, stdio: ["ignore", fd, fd] });
    const exited = new Promise<number | null>((done) => {
      child.once("error", () => done(null));
      child.once("exit", (code) => done(code));
    });
    child.unref();
    return { exited };
  } finally {
    closeSync(fd);
  }
};

export interface LocalOptions {
  readonly home: string;
  readonly secrets: SecretStore;
  /** The command that runs `operad`, or undefined when this computer has none. */
  readonly operad: () => Promise<readonly string[] | undefined>;
  /** The environment `operad` runs with (the login shell's PATH). */
  readonly env: () => Promise<Readonly<Record<string, string | undefined>>>;
  readonly run?: Runner;
  readonly spawn?: ServeSpawner;
  readonly fetch?: FetchLike;
  /** Waits `ms`; a test passes one that does not wait. */
  readonly wait?: (ms: number) => Promise<void>;
  /** Reads a file, undefined when there is none; a test passes a fake. */
  readonly readText?: (path: string) => string | undefined;
}

export type LocalResult =
  | { readonly state: "running"; readonly url: string; readonly token: string }
  | { readonly state: "failed"; readonly message: string };

const realRead = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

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

/** The last lines of the log a started server wrote, for the reason it stopped. */
function logTail(text: string | undefined): string {
  const lines = (text ?? "").trim().split("\n").filter((line) => line.trim() !== "");
  return lines.slice(-3).join(" ").trim();
}

/**
 * This computer's server with the app's token: uses the serve that answers,
 * starts `operad serve` when none does, and makes the app's token with
 * `operad serve token --client` when the keychain has none the server takes.
 */
export async function ensureLocal(options: LocalOptions): Promise<LocalResult> {
  const fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
  const read = options.readText ?? realRead;
  const wait = options.wait ?? sleep;
  const runFile = join(options.home, "serve.json");
  const answering = async (): Promise<string | undefined> => {
    const origin = runFileOrigin(read(runFile));
    if (origin === undefined) return undefined;
    try {
      // Any answer counts: without a token the server says 401.
      await fetchImpl(`${origin}/v1/projects`, { method: "GET" });
      return origin;
    } catch {
      return undefined;
    }
  };

  let url = await answering();
  if (url === undefined) {
    const command = await options.operad();
    if (command === undefined) {
      return { state: "failed", message: "operad is not installed on this computer, and no server answers" };
    }
    const log = join(options.home, "desktop-serve.log");
    let child: ServeChild;
    try {
      child = (options.spawn ?? spawnServe)(
        [...command, "serve"],
        log,
        { ...(await options.env()), OPERAD_HOME: options.home },
        workingFolder(command),
      );
    } catch (error) {
      return { state: "failed", message: `the server could not start: ${messageOf(error)}` };
    }
    let ended = false;
    void child.exited.then(() => {
      ended = true;
    });
    for (let attempt = 0; attempt < START_TRIES && url === undefined; attempt += 1) {
      await wait(START_GAP_MS);
      url = await answering();
      if (url === undefined && ended) {
        const tail = logTail(read(log));
        return { state: "failed", message: `the server stopped as it started${tail === "" ? "" : `: ${tail}`}` };
      }
    }
    if (url === undefined) return { state: "failed", message: "the server started but does not answer" };
  }

  let token = await options.secrets.get(url).catch(() => undefined);
  if (token !== undefined) {
    try {
      await operadClient({ baseUrl: url, token, fetch: fetchImpl }).listProjects();
    } catch (error) {
      if (error instanceof OperadApiError && error.status === 401) token = undefined;
    }
  }
  if (token === undefined) {
    const command = await options.operad();
    if (command === undefined) {
      return { state: "failed", message: "operad is not installed on this computer, so the app cannot make its token" };
    }
    const made = await (options.run ?? run)([...command, "serve", "token", "--client", LOCAL_CLIENT], {
      env: { ...(await options.env()), OPERAD_HOME: options.home },
      cwd: workingFolder(command),
      timeoutMs: 30_000,
    });
    const printed = made.stdout.trim();
    if (made.code !== 0 || printed === "") {
      return { state: "failed", message: `the app's token could not be made: ${made.stderr.trim() || "no token"}` };
    }
    token = printed;
    await options.secrets.set(url, token);
  }
  return { state: "running", url, token };
}

/** The PATH of the person's login shell, so a GUI app finds what a terminal finds. */
export async function loginPath(runner: Runner = run, platform: NodeJS.Platform = process.platform): Promise<string> {
  const current = process.env["PATH"] ?? "";
  if (platform === "win32") return cleanPath(current);
  const shell = process.env["SHELL"] ?? "/bin/zsh";
  const mark = "__OPERAD_PATH__";
  const result = await runner([shell, "-ilc", `printf '${mark}%s${mark}' "$PATH"`], { timeoutMs: 5000 });
  const found = new RegExp(`${mark}(.*)${mark}`).exec(result.stdout)?.[1];
  const extra = [join(homedir(), ".bun", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  return cleanPath([found ?? current, ...extra].join(delimiter));
}

/**
 * How to run `operad`: the command on the PATH, else, when the app runs from
 * this repository's source, the repository's `bin/operad.ts` with the app's Bun.
 */
export function findOperad(
  path: string,
  which: (command: string, path: string) => string | null = (command, p) => Bun.which(command, { PATH: p }),
  repositoryEntry: string = resolve(import.meta.dir, "../../../bin/operad.ts"),
  exists: (path: string) => boolean = existsSync,
): readonly string[] | undefined {
  const installed = which("operad", path);
  // A relative answer would depend on the folder the app runs in.
  if (installed !== null && isAbsolute(installed)) return [installed];
  if (exists(repositoryEntry)) return [process.execPath, repositoryEntry];
  return undefined;
}

/** The PATH without empty or relative entries, which would look in whatever folder a command runs in. */
export function cleanPath(path: string): string {
  return path
    .split(delimiter)
    .filter((entry) => entry !== "" && isAbsolute(entry))
    .join(delimiter);
}

/**
 * The folder `operad` runs in: this repository's root when the app runs
 * `bin/operad.ts` from source, the person's home folder otherwise.
 */
export function workingFolder(command: readonly string[], home: string = homedir()): string {
  const entry = command[1];
  if (command.length === 2 && entry !== undefined && /[\\/]bin[\\/]operad\.ts$/.test(entry)) return resolve(entry, "..", "..");
  return home;
}
