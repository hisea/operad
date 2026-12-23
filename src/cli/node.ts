/**
 * `operad node` (ADR 0002 D11), on a worker node only:
 *
 *   operad node join <server> --code <join code> --fingerprint <SHA256:…> [--dir <folder>]
 *   operad node run [--dir <folder>]
 *
 * `join` is setup, run once by a person: it checks the server's key against
 * the fingerprint the person read on the server's machine, makes the node's
 * key pair, registers the public key with the join code, takes the server's
 * version of operad into the folder's `current`, and installs the daemon as a
 * user service (systemd on Linux, with lingering so it starts at boot; a
 * LaunchAgent on a Mac, which starts at login). `run` is the daemon the
 * service starts. A daemon that finds itself run by the service of the
 * earlier name moves to the new one by itself (`./node-move.ts`).
 *
 * `bin/operad.ts` loads this file on its own, without the server's: the node
 * has no packages installed.
 */

import { chmodSync, closeSync, existsSync, mkdirSync, openSync, rmSync, writeSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { fingerprintOf, isPublicKey, makeKeyPair, NODE_PATHS, serverAddressProblem } from "../connection/node-crypto.ts";
import { sourceCommit } from "../connection/node-version.ts";
import {
  daemonSystemClock,
  NODE_FILES,
  NodeRefusal,
  openConnection,
  readNodeFolder,
  RESTART_EXIT_CODE,
  runDaemon,
  takeVersion,
  type DaemonClock,
  type NodeConfig,
  messageOfResponse,
  OPEN_TIMEOUT_MS,
} from "./node-daemon.ts";
import { nodeAgentVersions } from "./node-agents.ts";
import { EARLIER_NODE_SERVICE_LABEL } from "./earlier-names.ts";
import { moveNodeService, NODE_SERVICE_LABEL, runningService } from "./node-move.ts";
import { installService, realServiceHost, type ServiceHost, type ServiceSpec } from "./service.ts";

export { NODE_SERVICE_LABEL };

const USAGE = "usage: operad node join <server> --code <join code> --fingerprint <SHA256:…> [--dir <folder>] | node run [--dir <folder>]";

type Env = Readonly<Record<string, string | undefined>>;

export interface NodeIo {
  write(text: string): void;
  error(text: string): void;
}

export interface NodeMainOptions {
  readonly io?: NodeIo | undefined;
  /** The service manager; a test gives one whose commands are found on its own PATH. */
  readonly host?: ServiceHost | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly clock?: DaemonClock | undefined;
  /** Ends `run`; production ends it on SIGTERM and SIGINT. */
  readonly signal?: AbortSignal | undefined;
  /** What this node has of the agents; a test says, so that no program of its machine is asked. */
  readonly agentVersions?: typeof nodeAgentVersions | undefined;
  /** The label of the service that runs this daemon; a test says it. */
  readonly serviceLabel?: (() => string | undefined) | undefined;
}

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

function value(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  if (at < 0) return undefined;
  const given = args[at + 1];
  if (given === undefined || given.startsWith("--")) throw new UsageError(`${name} needs a value`);
  return given;
}

/** The daemon's folder: `--dir`, else `OPERAD_NODE_DIR`, else `~/.operad-node`. */
export function nodeDirOf(args: readonly string[], env: Env): string {
  const given = value(args, "--dir") ?? env.OPERAD_NODE_DIR;
  return resolve(given !== undefined && given.length > 0 ? given : join(homedir(), ".operad-node"));
}

/** Writes a file that must not exist yet, of mode 600. */
function writeNew(path: string, text: string): void {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

/** The service that runs the daemon from the folder's `current`. */
export function nodeServiceSpec(dir: string, platform: NodeJS.Platform, env: Env): ServiceSpec {
  return {
    platform,
    label: NODE_SERVICE_LABEL,
    replaces: EARLIER_NODE_SERVICE_LABEL,
    program: [process.execPath, join(dir, NODE_FILES.current, "bin", "operad.ts")],
    arguments: ["node", "run", "--dir", dir],
    home: dir,
    port: 0,
    path: env.PATH ?? "",
    serviceDir: env.OPERAD_SERVICE_DIR,
    logFile: join(dir, "daemon.log"),
    description: "operad worker node daemon",
  };
}

async function join_(args: readonly string[], env: Env, io: NodeIo, options: NodeMainOptions): Promise<number> {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux" && platform !== "darwin") throw new UsageError("a worker node runs Linux or macOS");
  const server = args.find((arg, index) => index > 0 && !arg.startsWith("--") && !["--code", "--fingerprint", "--dir"].includes(args[index - 1] ?? ""));
  if (server === undefined) throw new UsageError(USAGE);
  const problem = serverAddressProblem(server);
  if (problem !== undefined) throw new UsageError(problem);
  const dir = nodeDirOf(args, env);
  const configPath = join(dir, NODE_FILES.config);
  let config: NodeConfig;
  let privatePem: string;
  const code = value(args, "--code");
  if (existsSync(configPath) && code === undefined) {
    // Joined before: the service is put in place again, with no new key and no code.
    ({ config, privatePem } = readNodeFolder(dir));
    if (config.server.replace(/\/+$/, "") !== server.replace(/\/+$/, "")) {
      throw new UsageError(`this folder joined ${config.server} already; give another --dir for another server`);
    }
    io.write(`this node joined ${config.server} as ${config.node} before; installing its service again\n`);
  } else {
    // A code joins anew, also in a folder that joined before: the node was removed, so its old key is no longer known.
    if (existsSync(configPath)) {
      const before = readNodeFolder(dir).config;
      if (before.server.replace(/\/+$/, "") !== server.replace(/\/+$/, "")) {
        throw new UsageError(`this folder joined ${before.server} already; give another --dir for another server`);
      }
    }
    const fingerprint = value(args, "--fingerprint");
    if (code === undefined || fingerprint === undefined) throw new UsageError(USAGE);
    const base = server.replace(/\/+$/, "");
    const identity = await fetch(`${base}${NODE_PATHS.identity}`);
    if (!identity.ok) throw new Error(`the server at ${server}: ${await messageOfResponse(identity)}`);
    const serverKey: unknown = ((await identity.json()) as { serverKey?: unknown } | null)?.serverKey;
    if (!isPublicKey(serverKey)) throw new Error(`the server at ${server} shows no key`);
    if (fingerprintOf(serverKey) !== fingerprint) {
      throw new NodeRefusal(
        `the server at ${server} shows key ${fingerprintOf(serverKey)}, not ${fingerprint}: it is not the server you read the code on. Nothing was written.`,
      );
    }
    const keys = makeKeyPair();
    const joined = await fetch(`${base}${NODE_PATHS.join}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, publicKey: keys.publicKey }),
    });
    if (!joined.ok) throw new NodeRefusal(`the server refused to join: ${await messageOfResponse(joined)}`);
    const answer = (await joined.json()) as { node?: unknown; serverKey?: unknown } | null;
    if (typeof answer?.node !== "string" || answer.serverKey !== serverKey) throw new Error("the server's answer to the join is not one this node reads");
    config = { server: base, node: answer.node, serverKey };
    privatePem = keys.privatePem;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    // The old key, if any, was removed on the server; the new one takes its file.
    rmSync(join(dir, NODE_FILES.key), { force: true });
    rmSync(configPath, { force: true });
    writeNew(join(dir, NODE_FILES.key), privatePem);
    writeNew(configPath, `${JSON.stringify({ $schema: "https://operad.io/schemas/node.schema.json", ...config }, null, 2)}\n`);
    io.write(`joined ${base} as ${config.node}; server key ${fingerprintOf(serverKey)}\n`);
  }
  const agents = await (options.agentVersions ?? nodeAgentVersions)(dir, AbortSignal.timeout(OPEN_TIMEOUT_MS));
  const connection = await openConnection(config, privatePem, undefined, undefined, agents);
  try {
    await takeVersion(dir, config, connection);
  } finally {
    connection.close();
  }
  io.write(`took the server's version ${connection.commit.slice(0, 12)}\n`);
  const host = options.host ?? realServiceHost(platform, env);
  if (platform === "linux") {
    // A user's service stops at logout and does not start at boot unless the user lingers.
    const user = env.USER ?? userInfo().username;
    const linger = await host.run(["loginctl", "enable-linger", user]);
    if (linger.code !== 0) {
      io.error(`could not let ${user}'s services run without a login (${linger.out.trim()}); run: loginctl enable-linger ${user}\n`);
    }
  }
  const kept = await installService(nodeServiceSpec(dir, platform, env), host);
  if (kept !== undefined) io.write(`${kept}\n`);
  io.write(`the service ${NODE_SERVICE_LABEL} runs the daemon${platform === "darwin" ? " (it starts when you log in)" : ""}\n`);
  return 0;
}

/** Whether systemd or launchd started this process, though not necessarily under one of the node's services. */
function startedByService(platform: NodeJS.Platform, env: Env): boolean {
  if (platform === "linux") return (env.INVOCATION_ID ?? "").length > 0;
  if (platform === "darwin") {
    const name = env.XPC_SERVICE_NAME;
    return name !== undefined && name.length > 0 && name !== "0";
  }
  return false;
}

async function run(args: readonly string[], env: Env, io: NodeIo, options: NodeMainOptions): Promise<number> {
  const dir = nodeDirOf(args, env);
  const { config, privatePem } = readNodeFolder(dir);
  const stop = new AbortController();
  const signal = options.signal ?? stop.signal;
  const end = (): void => stop.abort();
  if (options.signal === undefined) {
    process.on("SIGTERM", end);
    process.on("SIGINT", end);
  }
  const platform = options.platform ?? process.platform;
  const log = (line: string): void => io.error(`${new Date().toISOString()} ${line}\n`);
  const running = (options.serviceLabel ?? (() => runningService(platform, env)))();
  if (running === undefined && startedByService(platform, env)) {
    log(
      `the service that runs this daemon is not ${NODE_SERVICE_LABEL} or ${EARLIER_NODE_SERVICE_LABEL}; it stays on its service`,
    );
  }
  try {
    const ended = await runDaemon({
      dir,
      config,
      privatePem,
      commit: sourceCommit(),
      clock: options.clock ?? daemonSystemClock,
      log,
      signal,
      first: () =>
        moveNodeService({
          spec: nodeServiceSpec(dir, platform, env),
          host: options.host ?? realServiceHost(platform, env),
          dir,
          server: config.server,
          running,
          log,
          stopping: () => signal.aborted,
        }),
    });
    return ended.kind === "update" ? RESTART_EXIT_CODE : 0;
  } finally {
    process.off("SIGTERM", end);
    process.off("SIGINT", end);
  }
}

export async function nodeMain(args: readonly string[], env: Env = process.env, options: NodeMainOptions = {}): Promise<number> {
  const io: NodeIo = options.io ?? {
    write: (text) => void process.stdout.write(text),
    error: (text) => void process.stderr.write(text),
  };
  try {
    if (args[0] === "join") return await join_(args, env, io, options);
    if (args[0] === "run") return await run(args, env, io, options);
    io.error(`${USAGE}\n`);
    return 2;
  } catch (error) {
    io.error(`operad: ${error instanceof Error ? error.message : String(error)}\n`);
    return error instanceof UsageError ? 2 : 1;
  }
}
