/**
 * The `operad` command (ADR 0002 D11): `serve`, `doctor` and `mcp`. Nothing
 * else; daily work is in the apps and through MCP.
 *
 *   operad serve [--home <folder>] [--port <n>]       run the server in the foreground
 *   operad serve stop | restart                       through the service when one is installed
 *   operad serve install | uninstall                  the per-user service
 *   operad serve token --project <name> [--session <id>]   print a session token once
 *   operad serve token --client <name>                     print an app's token once
 *   operad doctor
 *   operad mcp --url <endpoint> [--token-file <path>]
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createClientToken, createSessionToken } from "../connection/index.ts";
import { isAlive } from "../platform/file-lock.ts";
import { messageOf } from "../platform/support.ts";
import {
  clearServeStopRequest,
  watchServeStopRequest,
  writeServeStopRequest,
} from "../platform/serve-presence.ts";
import { openStore } from "../store/index.ts";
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

const USAGE = `usage: operad serve [stop|restart|install|uninstall|token --project <name>|token --client <name>] | doctor | mcp --url <url>`;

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

async function serveToken(args: readonly string[], settings: Settings): Promise<void> {
  const client = option(args, "--client");
  if (client !== undefined) {
    const store = openStore({ path: storePath(settings.home) });
    try {
      // The only output, for an app's settings. It is not shown again.
      say(createClientToken(store, { client }).token);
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

export async function main(args: readonly string[], env: Env = process.env): Promise<number> {
  const host = realServiceHost();
  try {
    const [command, sub] = args;
    if (command === "mcp") {
      await runMcp(args, env);
      return 0;
    }
    const settings = settingsOf(args, env);
    const spec = serviceSpecOf(settings, env);
    if (command === "doctor") {
      const lines = await runDoctor({ ...settings, service: spec, host, path: env.PATH });
      for (const line of lines) say(formatDoctorLine(line));
      return lines.every((line) => line.ok) ? 0 : 1;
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
    note(`operad: ${messageOf(error)}`);
    return 1;
  }
}
