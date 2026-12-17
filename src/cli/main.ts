/**
 * The `operad` command (ADR 0002 D11): `serve`, `doctor`, `pair` and `mcp`.
 * Nothing else; daily work is in the apps and through MCP.
 *
 *   operad serve [--home <folder>] [--port <n>]       run the server in the foreground
 *   operad serve stop | restart                       through the service when one is installed
 *   operad serve install | uninstall                  the per-user service
 *   operad serve token --project <name> [--session <id>]   print a session token once
 *   operad serve token --client <name>                     print an app's token once
 *   operad doctor
 *   operad pair [--url <url>] [--name <name>] [--show-token]   show the pairing code in a terminal
 *   operad mcp --url <endpoint> [--token-file <path>]
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isatty } from "node:tty";
import {
  CLIENT_TOKEN_OBJECT_TYPE,
  createClientToken,
  createSessionToken,
  pairLink,
  replaceClientToken,
} from "../connection/index.ts";
import { isAlive } from "../platform/file-lock.ts";
import { messageOf } from "../platform/support.ts";
import {
  clearServeStopRequest,
  watchServeStopRequest,
  writeServeStopRequest,
} from "../platform/serve-presence.ts";
import { AlreadyExistsError, openStore } from "../store/index.ts";
import { encodeQr, QrTooLongError, renderQr } from "./qr.ts";
import { formatDoctorLine, runDoctor } from "./doctor.ts";
import { readHomeProjects } from "./home-projects.ts";
import { homeOf, portOf, runFilePath, storePath, type Env } from "./home.ts";
import { runMcp } from "./mcp.ts";
import { readRunFile, startServe } from "./serve.ts";
import {
  DEFAULT_SERVICE_LABEL,
  installService,
  realServiceHost,
  restartService,
  serviceStatus,
  stopService,
  uninstallService,
  type ServiceHost,
  type ServiceSpec,
} from "./service.ts";

const USAGE = `usage: operad serve [stop|restart|install|uninstall|token --project <name>|token --client <name>] | doctor | pair [--url <url>] [--name <name>] [--show-token] | mcp --url <url>`;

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
}

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

function option(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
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

async function serveForeground(settings: Settings): Promise<void> {
  const running = await startServe({ ...settings });
  note(`serving on ${running.url}`);
  clearServeStopRequest(settings.home);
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

function runningServe(home: string): { readonly pid: number } | undefined {
  try {
    const run = readRunFile(readFileSync(runFilePath(home), "utf8"));
    return run !== undefined && isAlive(run.pid) ? run : undefined;
  } catch {
    return undefined;
  }
}

async function gone(pid: number, limitMs: number): Promise<boolean> {
  const until = Date.now() + limitMs;
  while (Date.now() < until) {
    if (!isAlive(pid)) return true;
    await Bun.sleep(100);
  }
  return !isAlive(pid);
}

async function serveStop(settings: Settings, spec: ServiceSpec, host: ServiceHost): Promise<void> {
  const before = runningServe(settings.home);
  const status = await serviceStatus(spec, host);
  if (status.installed) {
    await stopService(spec, host);
  } else if (before !== undefined) {
    if (process.platform === "win32") writeServeStopRequest(settings.home, [before.pid]);
    else process.kill(before.pid, "SIGTERM");
  } else {
    say("no server is running");
    return;
  }
  if (before !== undefined && !(await gone(before.pid, 30_000))) throw new Error(`the server (pid ${before.pid}) did not stop`);
  say("stopped");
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
  const url = given === undefined ? `http://127.0.0.1:${settings.port}` : givenBaseUrl(given);
  const store = openStore({ path: storePath(settings.home) });
  let token = "";
  try {
    const wanted = givenName?.trim();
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
        token = createClientToken(store, { client }).token;
        break;
      } catch (error) {
        if (!(error instanceof AlreadyExistsError)) throw error;
        if (wanted !== undefined) throw new UsageError(`a token named "${wanted}" already exists`);
      }
    }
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
  const host = realServiceHost();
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
    const spec = serviceSpecOf(settings, env);
    if (command === "doctor") {
      const lines = await runDoctor({ ...settings, service: spec, host, path: env.PATH });
      for (const line of lines) say(formatDoctorLine(line));
      return lines.every((line) => line.ok) ? 0 : 1;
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
        await serveForeground(settings);
        return 0;
      case "stop":
        await serveStop(settings, spec, host);
        return 0;
      case "restart": {
        if (!(await serviceStatus(spec, host)).installed) throw new Error("no service is installed; run operad serve install");
        await restartService(spec, host);
        say("restarted");
        return 0;
      }
      case "install":
        await installService(spec, host);
        say(`installed service ${spec.label} for ${settings.home} on port ${settings.port}`);
        return 0;
      case "uninstall":
        await uninstallService(spec, host);
        say(`removed service ${spec.label}`);
        return 0;
      case "token":
        await serveToken(args, settings);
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
