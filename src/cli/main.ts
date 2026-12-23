/**
 * The `operad` command (ADR 0002 D11): `serve`, `doctor`, `pair` and `mcp`.
 * Nothing else; daily work is in the apps and through MCP.
 *
 *   operad serve [--home <folder>] [--port <n>]       run the server in the foreground
 *   operad serve stop | restart                       through the service when one is installed
 *   operad serve install | uninstall                  the per-user service
 *   operad serve token --project <name> [--session <id>]   print a session token once
 *   operad serve token --client <name>                     print an app's token once
 *   operad serve rename-project <old> <new> [--path <folder>]   move a project's id and folder in the home, server stopped
 *   operad doctor
 *   operad pair [--url <url>] [--name <name>] [--show-token]   show the pairing code in a terminal
 *   operad mcp --url <endpoint> [--token-file <path>]
 *   operad serve join-code --node <name>                  a worker node's join code, shown once
 *   operad node join | run                                on a worker node (`node.ts`, loaded by `bin/operad.ts` on its own)
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { isatty } from "node:tty";
import { agentSearchPath } from "../agents/index.ts";
import {
  CLIENT_TOKEN_OBJECT_TYPE,
  createClientToken,
  createJoinCode,
  NODE_ID as TAILNET_NODE_ID,
  NODE_TYPE as TAILNET_NODE_TYPE,
  JOIN_CODE_TTL_MS,
  loadServerKey,
  createSessionToken,
  lanAddresses,
  originOf,
  pairLink,
  readListenSettings,
  replaceClientToken,
  type Interfaces,
  type McpListenerStarter,
} from "../connection/index.ts";
import { isAlive } from "../platform/file-lock.ts";
import { DRAIN_GRACE_MS, systemClock, type Clock } from "../platform/process-group.ts";
import { messageOf } from "../platform/support.ts";
import {
  clearServeStopRequest,
  watchServeStopRequest,
  writeServeStopRequest,
} from "../platform/serve-presence.ts";
import { AlreadyExistsError, openStore, type Store } from "../store/index.ts";
import { encodeQr, QrTooLongError, renderQr } from "./qr.ts";
import { formatDoctorLine, runDoctor } from "./doctor.ts";
import { readHomeProjects } from "./home-projects.ts";
import { earlierHomeRefusal, homeOf, portOf, runFilePath, storePath, type Env } from "./home.ts";
import { runMcp, option } from "./mcp.ts";
import { renameProject, renameReport } from "./rename-project.ts";
import { clearServeStopping, readRunFile, startServe, writeServeStopping } from "./serve.ts";
import {
  DEFAULT_SERVICE_LABEL,
  installService,
  presentService,
  realServiceHost,
  restartService,
  servicePathForInstall,
  serviceStatus,
  stopService,
  uninstallService,
  type ServiceHost,
  type ServiceSpec,
} from "./service.ts";
import { EARLIER_SERVICE_LABEL } from "./earlier-names.ts";

const USAGE = `usage: operad serve [stop|restart|install|uninstall|token --project <name>|token --client <name>|join-code --node <name>|rename-project <old> <new> [--path <folder>]] | doctor | pair [--url <url>] [--name <name>] [--show-token] | mcp --url <url>`;

/** The name `operad pair` gives the client token it makes. */
export const PAIR_CLIENT = "operad app";

/** Where a command writes; tests pass a collector instead of the process. */
export interface CliIo {
  write(text: string): void;
  error(text: string): void;
}

/** Options a test may pass beside the environment. */
export interface MainOptions {
  readonly home?: string | undefined;
  readonly port?: number | undefined;
  readonly io?: CliIo | undefined;
  readonly isTTY?: boolean | undefined;
  /** The clock that bounds `serve stop` and schedules its checks. */
  readonly clock?: Clock | undefined;
  /** Replaces the service manager of this machine in a test. */
  readonly host?: ServiceHost | undefined;
  /** Whether a pid is alive; tests replace the process table. */
  readonly alive?: ((pid: number) => boolean) | undefined;
  /** Asks a pid to stop; tests record the signal instead of sending it. */
  readonly signal?: ((pid: number, signal: NodeJS.Signals) => void) | undefined;
  /** The system a test asks the stop path for. */
  readonly platform?: NodeJS.Platform | undefined;
  /** The interfaces listen addresses are checked against; tests replace the machine. */
  readonly interfaces?: Interfaces | undefined;
  /** Starts the server's listeners; tests replace Bun.serve. */
  readonly listen?: McpListenerStarter | undefined;
  /** The time a join code is made at; tests give their own. */
  readonly now?: (() => number) | undefined;
  /** `serve` asks the installed agents for their models once it has started; the program sets it, so a test starts no real agent. */
  readonly askModels?: boolean | undefined;
  /** Replaces the usual folders added to the PATH of `serve`; a test keeps clear of the machine's. */
  readonly folders?: readonly string[] | undefined;
}

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export interface Settings {
  readonly home: string;
  readonly port: number;
}

/** The home and port: the flags, else the environment, else the defaults. */
export function settingsOf(args: readonly string[], env: Env): Settings {
  const home = option(args, "--home");
  const port = option(args, "--port");
  return {
    home: home === undefined ? homeOf(env) : resolve(home),
    port: portOf(port === undefined ? env : { ...env, OPERAD_PORT: port }),
  };
}

/** The service of this home. A unique label and folder let a test keep clear of the real one. */
export function serviceSpecOf(settings: Settings, env: Env, platform: NodeJS.Platform = process.platform): ServiceSpec {
  const script = resolve(import.meta.dir, "../../bin/operad.ts");
  return {
    platform,
    label: env.OPERAD_SERVICE_LABEL ?? DEFAULT_SERVICE_LABEL,
    // A label of one's own is another service: it takes the place of none.
    replaces: env.OPERAD_SERVICE_LABEL === undefined ? EARLIER_SERVICE_LABEL : undefined,
    program: [process.execPath, script],
    home: settings.home,
    port: settings.port,
    path: env.PATH ?? "",
    serviceDir: env.OPERAD_SERVICE_DIR,
  };
}

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

function note(line: string): void {
  process.stderr.write(`${line}\n`);
}

async function serveForeground(
  settings: Settings,
  options: Pick<MainOptions, "io" | "interfaces" | "listen" | "askModels"> = {},
): Promise<void> {
  const running = await startServe({
    ...settings,
    ...(options.interfaces === undefined ? {} : { interfaces: options.interfaces }),
    ...(options.listen === undefined ? {} : { listen: options.listen }),
    ...(options.askModels === undefined ? {} : { askModels: options.askModels }),
  });
  const writeNote = (line: string): void => {
    if (options.io === undefined) note(line);
    else options.io.error(`${line}\n`);
  };
  clearServeStopRequest(settings.home);
  writeNote(`serving on ${running.url}`);
  for (const origin of running.origins.slice(1)) writeNote(`also on ${origin}/mcp`);
  const done = Promise.withResolvers<void>();
  const stop = (): void => {
    void running.stop().then(done.resolve, done.reject);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  // Windows has no SIGTERM to send; `serve stop` writes a request file there.
  const unwatch = watchServeStopRequest(settings.home, (pids) => {
    if (pids.includes(process.pid)) stop();
  });
  await done.promise;
  unwatch();
}

/** How often `serve stop` checks whether the server has exited. */
export const SERVE_STOP_POLL_MS = 100;
/** How long `serve stop` waits before it says once that the server is stopping. */
export const SERVE_STOP_NOTICE_MS = 1_000;
/**
 * How long the server may take to stop its running commands and agent sessions
 * when `serve stop` waits for it.
 */
export const SERVE_STOP_GRACE_MS = 5_000;

/** The `serve stop` wait: the stop grace plus the output draining after it. */
export const SERVE_STOP_BOUND_MS = SERVE_STOP_GRACE_MS + DRAIN_GRACE_MS;

export interface WaitForExitOptions {
  readonly clock?: Clock | undefined;
  readonly alive?: ((pid: number) => boolean) | undefined;
  /** Called once, after more than a moment with the process still alive. */
  readonly onWait?: (() => void) | undefined;
  readonly pollMs?: number | undefined;
  readonly noticeMs?: number | undefined;
  readonly boundMs?: number | undefined;
}

/** Waits until the pid is gone, or until the bound passes. */
export async function waitForExit(
  pid: number,
  options: WaitForExitOptions = {},
): Promise<"exited" | "timeout"> {
  const clock = options.clock ?? systemClock;
  const alive = options.alive ?? isAlive;
  if (!alive(pid)) return "exited";
  const pollMs = options.pollMs ?? SERVE_STOP_POLL_MS;
  const noticeMs = options.noticeMs ?? SERVE_STOP_NOTICE_MS;
  const boundMs = options.boundMs ?? SERVE_STOP_BOUND_MS;
  return new Promise((resolve) => {
    let settled = false;
    let poll: unknown;
    let notice: unknown;
    let deadline: unknown;
    const clear = (): void => {
      if (poll !== undefined) clock.clearTimeout(poll);
      if (notice !== undefined) clock.clearTimeout(notice);
      if (deadline !== undefined) clock.clearTimeout(deadline);
      poll = undefined;
      notice = undefined;
      deadline = undefined;
    };
    const finish = (outcome: "exited" | "timeout"): void => {
      if (settled) return;
      settled = true;
      clear();
      resolve(outcome);
    };
    const armPoll = (): void => {
      poll = clock.setTimeout(() => {
        poll = undefined;
        if (settled) return;
        if (!alive(pid)) {
          finish("exited");
          return;
        }
        armPoll();
      }, pollMs);
    };
    armPoll();
    notice = clock.setTimeout(() => {
      notice = undefined;
      if (settled) return;
      if (!alive(pid)) {
        finish("exited");
        return;
      }
      options.onWait?.();
    }, noticeMs);
    deadline = clock.setTimeout(() => {
      deadline = undefined;
      if (settled) return;
      if (!alive(pid)) {
        finish("exited");
        return;
      }
      finish("timeout");
    }, boundMs);
  });
}

function writeLine(io: CliIo | undefined, line: string): void {
  if (io === undefined) process.stdout.write(`${line}\n`);
  else io.write(`${line}\n`);
}

function runningServe(
  home: string,
  alive: (pid: number) => boolean,
): { readonly pid: number } | undefined {
  try {
    const run = readRunFile(readFileSync(runFilePath(home), "utf8"));
    return run !== undefined && alive(run.pid) ? run : undefined;
  } catch {
    return undefined;
  }
}

export interface ServeStopOptions {
  readonly io?: CliIo | undefined;
  readonly clock?: Clock | undefined;
  readonly alive?: ((pid: number) => boolean) | undefined;
  readonly signal?: ((pid: number, signal: NodeJS.Signals) => void) | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

export async function serveStop(
  settings: Settings,
  spec: ServiceSpec,
  host: ServiceHost,
  options: ServeStopOptions = {},
): Promise<void> {
  const alive = options.alive ?? isAlive;
  const platform = options.platform ?? process.platform;
  const send =
    options.signal ??
    ((pid: number, signal: NodeJS.Signals): void => {
      process.kill(pid, signal);
    });
  const before = runningServe(settings.home, alive);
  const status = await serviceStatus(spec, host);
  if (status.installed) {
    try {
      await stopService(spec, host);
    } catch (error) {
      if (before !== undefined) clearServeStopping(settings.home, before.pid);
      throw error;
    }
    if (before !== undefined) writeServeStopping(settings.home, before.pid);
  } else if (before !== undefined) {
    if (platform === "win32") {
      writeServeStopRequest(settings.home, [before.pid]);
      writeServeStopping(settings.home, before.pid);
    } else {
      try {
        send(before.pid, "SIGTERM");
      } catch (error) {
        clearServeStopping(settings.home, before.pid);
        if (alive(before.pid)) throw error;
      }
      if (alive(before.pid)) writeServeStopping(settings.home, before.pid);
      else {
        // The signal was delivered and the server already exited; leave no
        // marker naming a process that is gone.
        clearServeStopping(settings.home, before.pid);
      }
    }
  } else {
    writeLine(options.io, "no server is running");
    return;
  }
  if (before !== undefined) {
    const outcome = await waitForExit(before.pid, {
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      alive,
      onWait: () => {
        writeLine(
          options.io,
          `the server (pid ${before.pid}) is stopping; waiting for it to exit`,
        );
      },
    });
    if (outcome === "timeout") {
      throw new Error(
        `the server (pid ${before.pid}) is still stopping; waiting for it to exit`,
      );
    }
    clearServeStopping(settings.home, before.pid);
  }
  writeLine(options.io, "stopped");
}

/** The `--url` a person named, as the base URL it spells. */
function givenBaseUrl(given: string): string {
  let url: URL;
  try {
    url = new URL(given);
  } catch {
    throw new UsageError("--url must be an http or https URL");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new UsageError("--url must be an http or https URL without credentials or a query");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** Makes a pair's client token, picking the next numbered name when one is taken. */
export function createPairClientToken(store: Store, wanted?: string): string {
  for (;;) {
    let client: string;
    if (wanted !== undefined) {
      client = wanted;
    } else {
      let number = 1;
      for (;;) {
        client = number === 1 ? PAIR_CLIENT : `${PAIR_CLIENT} ${number}`;
        if (store.get(CLIENT_TOKEN_OBJECT_TYPE, client) === undefined) break;
        number += 1;
      }
    }
    try {
      return createClientToken(store, { client }).token;
    } catch (error) {
      if (!(error instanceof AlreadyExistsError)) throw error;
      if (wanted !== undefined) throw new UsageError(`a token named "${wanted}" already exists`);
    }
  }
}

async function commandPair(
  settings: Settings,
  io: CliIo,
  argv: readonly string[],
  terminal: boolean,
): Promise<number> {
  let given: string | undefined;
  let givenName: string | undefined;
  let showToken = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--show-token") {
      showToken = true;
    } else if (arg === "--home" || arg === "--port") {
      index += 1;
    } else if (arg === "--url") {
      given = argv[index + 1];
      index += 1;
      if (given === undefined) throw new UsageError("--url needs a value");
    } else if (arg.startsWith("--url=")) {
      given = arg.slice("--url=".length);
    } else if (arg === "--name") {
      givenName = argv[index + 1];
      index += 1;
      if (givenName === undefined) throw new UsageError("--name needs a value");
    } else if (arg.startsWith("--name=")) {
      givenName = arg.slice("--name=".length);
    } else {
      throw new UsageError(`pair: unknown argument "${arg}"`);
    }
  }
  if (givenName !== undefined && givenName.trim().length === 0) {
    throw new UsageError("--name needs a value");
  }
  if (!terminal && !showToken) {
    throw new UsageError(
      "pair prints the token and needs a terminal; pass --show-token to print it anyway",
    );
  }
  if (given === undefined && settings.port === 0) {
    throw new UsageError("--port is 0; give the address with --url");
  }
  let url: string;
  if (given !== undefined) {
    url = givenBaseUrl(given);
  } else {
    const listen = await readListenSettings(settings.home);
    if (!listen.ok) throw new Error(listen.message);
    const lan = lanAddresses(listen.addresses);
    const chosen = lan[0];
    url = chosen === undefined ? `http://127.0.0.1:${settings.port}` : originOf(chosen, settings.port);
    if (chosen !== undefined) {
      io.error(
        lan.length > 1
          ? `pairing on ${chosen}, the first of ${lan.length} listen addresses; pass --url to use another\n`
          : `pairing on ${chosen}, the address the server listens on besides 127.0.0.1\n`,
      );
    }
  }
  const store = openStore({ path: storePath(settings.home) });
  let token = "";
  try {
    token = createPairClientToken(store, givenName?.trim());
  } finally {
    store.close();
  }
  const link = pairLink(url, token);
  io.write(`url ${url}\n`);
  if (showToken) {
    io.write(`token ${token}\n`);
    io.write(`link ${link}\n`);
    return 0;
  }
  try {
    io.write(`\nScan this in the operad app:\n\n${renderQr(encodeQr(link))}`);
  } catch (error) {
    if (!(error instanceof QrTooLongError)) throw error;
    throw new UsageError("The link is too long for a QR code; pass --show-token to print it");
  }
  return 0;
}

/** The server's tailnet address when its node runs with https, from the node's status in the store. */
function tailnetUrl(store: Store): string | undefined {
  const url = store.get(TAILNET_NODE_TYPE, TAILNET_NODE_ID)?.data.url;
  return typeof url === "string" && url.startsWith("https://") ? url : undefined;
}

/**
 * Prints a worker node's join code once, with the server key's fingerprint the
 * person checks on the node, and the command to run there.
 */
function serveJoinCode(args: readonly string[], settings: Settings, io: CliIo, now: () => number): void {
  const node = option(args, "--node");
  if (node === undefined) throw new UsageError("give the worker node's name with --node <name>");
  const key = loadServerKey(settings.home);
  const store = openStore({ path: storePath(settings.home) });
  try {
    const { code } = createJoinCode(store, node, now());
    const url = tailnetUrl(store) ?? "https://<this server's name>.<tailnet>.ts.net";
    io.write(`join code ${code} (for ${node}; it works once, for ${JOIN_CODE_TTL_MS / 60_000} minutes)\n`);
    io.write(`server key ${key.fingerprint}\n`);
    io.write(`on the node: bun bin/operad.ts node join ${url} --code ${code} --fingerprint ${key.fingerprint}\n`);
  } finally {
    store.close();
  }
}

async function serveToken(args: readonly string[], settings: Settings): Promise<void> {
  const client = option(args, "--client");
  if (client !== undefined) {
    const store = openStore({ path: storePath(settings.home) });
    try {
      // The only output, for an app's settings. It is not shown again.
      say(replaceClientToken(store, { client }).token);
    } finally {
      store.close();
    }
    return;
  }
  const project = option(args, "--project");
  if (project === undefined) throw new Error("give the project with --project <name>, or an app with --client <name>");
  const projects = await readHomeProjects(settings.home);
  if (!projects.ok) throw new Error(projects.message);
  if (!projects.projects.some((item) => item.id === project)) {
    throw new Error(`no project "${project}" in ${settings.home}/projects.json`);
  }
  const store = openStore({ path: storePath(settings.home) });
  try {
    const { token } = createSessionToken(store, { session: option(args, "--session") ?? `${project}-lead`, projects: [project] });
    // The only output, so a person can put it into an MCP client config. It is not shown again.
    say(token);
  } finally {
    store.close();
  }
}

/** `serve rename-project <old> <new> [--path <folder>]`, with the server stopped. */
async function serveRenameProject(
  argv: readonly string[],
  settings: Settings,
  io: CliIo,
  options: Pick<MainOptions, "now" | "alive">,
): Promise<void> {
  const ids: string[] = [];
  let path: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--home" || arg === "--port") {
      index += 1;
    } else if (arg === "--path") {
      path = argv[index + 1];
      index += 1;
      if (path === undefined || path.length === 0) throw new UsageError("--path needs a folder");
    } else if (arg.startsWith("--")) {
      throw new UsageError(`rename-project: unknown argument "${arg}"`);
    } else {
      ids.push(arg);
    }
  }
  const [from, to] = ids;
  if (from === undefined || to === undefined || ids.length !== 2) {
    throw new UsageError("usage: operad serve rename-project <old id> <new id> [--path <new folder>]");
  }
  const result = await renameProject({
    home: settings.home,
    from,
    to,
    ...(path === undefined ? {} : { path }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.alive === undefined ? {} : { alive: options.alive }),
  });
  for (const line of renameReport(result, settings.home)) io.write(`${line}\n`);
}

export async function main(
  args: readonly string[],
  env: Env = process.env,
  options: MainOptions = {},
): Promise<number> {
  const io: CliIo = options.io ?? {
    write: (text) => {
      process.stdout.write(text);
    },
    error: (text) => {
      process.stderr.write(text);
    },
  };
  const host = options.host ?? realServiceHost();
  try {
    const [command, sub] = args;
    if (command === "mcp") {
      await runMcp(args, env);
      return 0;
    }
    const base = settingsOf(args, env);
    const settings: Settings = {
      home: options.home === undefined ? base.home : resolve(options.home),
      port: options.port === undefined ? base.port : options.port,
    };
    const spec = serviceSpecOf(settings, env, options.platform);
    if (command === "doctor") {
      const lines = await runDoctor({ ...settings, service: presentService(spec, host), host, path: env.PATH });
      for (const line of lines) say(formatDoctorLine(line));
      return lines.every((line) => line.ok) ? 0 : 1;
    }
    if (command === "pair" || command === "serve") {
      const refusal = earlierHomeRefusal(settings.home);
      if (refusal !== undefined) {
        io.error(`${refusal}\n`);
        return 1;
      }
    }
    if (command === "pair") {
      return await commandPair(settings, io, args.slice(1), options.isTTY ?? isatty(1));
    }
    if (command !== "serve") {
      note(USAGE);
      return 2;
    }
    switch (sub === undefined || sub.startsWith("--") ? "run" : sub) {
      case "run":
        // Everything that runs an agent looks on this process's PATH, and a service's PATH was written
        // once: the usual folders are added, also those that a later install makes.
        process.env.PATH = agentSearchPath(env.PATH ?? process.env.PATH ?? "", homedir(), process.platform, options.folders);
        await serveForeground(settings, options);
        return 0;
      case "stop":
        await serveStop(settings, presentService(spec, host), host, {
          io,
          ...(options.clock === undefined ? {} : { clock: options.clock }),
          ...(options.alive === undefined ? {} : { alive: options.alive }),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(options.platform === undefined ? {} : { platform: options.platform }),
        });
        return 0;
      case "restart": {
        const present = presentService(spec, host);
        if (!(await serviceStatus(present, host)).installed) throw new Error("no service is installed; run operad serve install");
        await restartService(present, host);
        say("restarted");
        return 0;
      }
      case "install": {
        const path = await servicePathForInstall(env, {
          platform: spec.platform,
          home: host.userHome,
          exists: (candidate) => host.exists(candidate),
          fromTerminal: options.isTTY ?? isatty(1),
        });
        const kept = await installService({ ...spec, path }, host);
        if (kept !== undefined) io.write(`${kept}\n`);
        say(`installed service ${spec.label} for ${settings.home} on port ${settings.port}`);
        return 0;
      }
      case "uninstall": {
        const kept = await uninstallService(spec, host);
        if (kept !== undefined) io.write(`${kept}\n`);
        say(`removed service ${spec.label}`);
        return 0;
      }
      case "token":
        await serveToken(args, settings);
        return 0;
      case "join-code":
        serveJoinCode(args, settings, io, options.now ?? Date.now);
        return 0;
      case "rename-project":
        await serveRenameProject(args.slice(2), settings, io, options);
        return 0;
      default:
        note(USAGE);
        return 2;
    }
  } catch (error) {
    io.error(`operad: ${messageOf(error)}\n`);
    return error instanceof UsageError ? 2 : 1;
  }
}
