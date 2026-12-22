/**
 * A worker node for a test: a server child with the endpoint, a real daemon
 * child that joined it, and a proxy between them that can drop the connection.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { makeKeyPair, NODE_PATHS } from "../../src/connection/node-crypto.ts";
import { sourceCommit } from "../../src/connection/node-version.ts";
import { tempRoot } from "../support.ts";
import { Lines } from "./lines.ts";
import { installScriptedClaude } from "./scripted-claude-install.ts";

const ROOT = resolve(import.meta.dir, "../..");
const OPERAD = join(ROOT, "bin/operad.ts");

const children: Bun.Subprocess[] = [];
const proxies: { stop(): void }[] = [];

/** Ends every child and proxy the test started; call it after each test. */
export async function stopNodeWorld(): Promise<void> {
  for (const child of children.splice(0)) {
    child.kill("SIGKILL");
    await child.exited;
  }
  for (const proxy of proxies.splice(0)) proxy.stop();
}

/** Has `stopNodeWorld` end a child the test started itself. */
export function endAfterTest(child: Bun.Subprocess): void {
  children.push(child);
}

export interface Served {
  readonly child: Bun.Subprocess<"pipe", "pipe", "inherit">;
  readonly out: Lines;
  readonly port: number;
  readonly code: string | undefined;
  say(line: string): void;
}

/** Starts a server fixture; `join_` makes it print a join code for that node. */
export async function startServer(
  script: string,
  where: { readonly home: string; readonly repo: string },
  port = 0,
  join_?: string,
): Promise<Served> {
  const commit = sourceCommit(ROOT);
  if (commit === undefined) throw new Error("this checkout has no commit");
  const child = Bun.spawn({
    cmd: [process.execPath, script],
    env: {
      ...process.env,
      NODE_TEST_HOME: where.home,
      NODE_TEST_REPO: where.repo,
      NODE_TEST_COMMIT: commit,
      NODE_TEST_SOURCE: ROOT,
      NODE_TEST_PORT: String(port),
      ...(join_ === undefined ? {} : { NODE_JOIN: join_ }),
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  children.push(child);
  const out = new Lines(child.stdout);
  const ready = await out.next((line) => line.startsWith("ready "), 0);
  const code = join_ === undefined ? undefined : (await out.next((line) => line.startsWith("code "), 0)).slice(5);
  return {
    child,
    out,
    port: Number(ready.slice(6)),
    code,
    say: (line) => {
      void child.stdin.write(`${line}\n`);
      void child.stdin.flush();
    },
  };
}

/**
 * Stands between the daemon and the server, as the network does. `drop` cuts
 * every request that is open, the connection's stream included, and refuses
 * new ones until `open`.
 */
export interface Proxy {
  readonly url: string;
  /** How many requests it holds unanswered. */
  readonly held: number;
  drop(): void;
  open(): void;
  /** While on, each output send is taken and never answered, as over a link that died without a word. */
  holdOutput(on: boolean): void;
  /** While on, each end of a run is taken and never answered nor passed on. */
  holdExit(on: boolean): void;
  /** Holds output sends, as `holdOutput(true)`, once the next run's end has passed. */
  holdOutputAfterExit(): void;
  /** Holds the next output send until `fail` answers it with an error; the connection stays open. */
  failNextOutput(): void;
  /** Answers the held send with an error. */
  fail(): void;
  stop(): void;
}

export function startProxy(target: () => number): Proxy {
  const going = new Set<AbortController>();
  let up = true;
  let holding = false;
  let held = 0;
  let failNext = false;
  let holdNext = false;
  let holdingExit = false;
  let failing: ((answer: Response) => void) | undefined;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      if (!up) return new Response("down", { status: 503 });
      const url = new URL(request.url);
      if (failNext && url.pathname === NODE_PATHS.output) {
        failNext = false;
        held += 1;
        return await new Promise<Response>((answer) => {
          failing = answer;
        });
      }
      if ((holding && url.pathname === NODE_PATHS.output) || (holdingExit && url.pathname === NODE_PATHS.exit)) {
        held += 1;
        return await new Promise<Response>(() => undefined);
      }
      const cut = new AbortController();
      going.add(cut);
      try {
        const answer = await fetch(`http://127.0.0.1:${target()}${url.pathname}${url.search}`, {
          method: request.method,
          headers: request.headers,
          ...(request.method === "GET" ? {} : { body: await request.arrayBuffer() }),
          signal: cut.signal,
        });
        if (holdNext && url.pathname === NODE_PATHS.exit) {
          holdNext = false;
          holding = true;
        }
        const reader = answer.body?.getReader();
        // A cut ends the answer where it is, as a closed connection does.
        const body =
          reader === undefined
            ? null
            : new ReadableStream<Uint8Array>({
                async pull(controller) {
                  try {
                    const next = await reader.read();
                    if (next.done) controller.close();
                    else controller.enqueue(next.value);
                  } catch {
                    controller.close();
                  }
                },
                cancel() {
                  cut.abort();
                },
              });
        return new Response(body, { status: answer.status, headers: answer.headers });
      } catch {
        return new Response("cut", { status: 502 });
      }
    },
  });
  const made: Proxy = {
    url: `http://127.0.0.1:${server.port}`,
    get held() {
      return held;
    },
    holdOutput: (on) => {
      holding = on;
    },
    holdExit: (on) => {
      holdingExit = on;
    },
    holdOutputAfterExit: () => {
      holdNext = true;
    },
    failNextOutput: () => {
      failNext = true;
    },
    fail: () => {
      if (failing === undefined) throw new Error("no output send is held");
      failing(new Response("stumbled", { status: 500 }));
      failing = undefined;
    },
    drop: () => {
      up = false;
      for (const cut of going) cut.abort();
      going.clear();
    },
    open: () => {
      up = true;
    },
    stop: () => void server.stop(true),
  };
  proxies.push(made);
  return made;
}

/** Joins node `linux` to the served child and writes the daemon's folder, as `node join` does. */
export async function joinedFolder(served: Served, address = `http://127.0.0.1:${served.port}`): Promise<string> {
  const keys = makeKeyPair();
  const response = await fetch(`http://127.0.0.1:${served.port}${NODE_PATHS.join}`, {
    method: "POST",
    body: JSON.stringify({ code: served.code, publicKey: keys.publicKey }),
  });
  if (response.status !== 200) throw new Error(`the join was refused: ${await response.text()}`);
  const answer = (await response.json()) as { serverKey: string };
  const dir = join(await tempRoot("operad-node-"), "node");
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, "node-key.pem"), keys.privatePem, { mode: 0o600 });
  writeFileSync(join(dir, "node.json"), JSON.stringify({ server: address, node: "linux", serverKey: answer.serverKey }));
  return dir;
}

export interface Daemon {
  readonly child: Bun.Subprocess<"ignore", "ignore", "pipe">;
  readonly err: Lines;
}

export function startDaemon(dir: string, env: Readonly<Record<string, string>> = {}, operad: string = OPERAD): Daemon {
  // A daemon asks its claude for its version: it finds the scripted one first, never this machine's own.
  const bin = join(dir, "..", "test-bin");
  installScriptedClaude(bin);
  const child = Bun.spawn({
    cmd: [process.execPath, operad, "node", "run", "--dir", dir],
    env: { ...process.env, ...env, PATH: env.PATH ?? `${bin}:${process.env.PATH ?? ""}` },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  children.push(child);
  return { child, err: new Lines(child.stderr) };
}

/** A script that starts a program in a session of its own, which its process group does not hold, then waits. */
export function holdingScript(folder: string): string {
  const script = join(folder, "hold.sh");
  writeFileSync(
    script,
    [
      `perl -e 'use POSIX qw(setsid); setsid(); open(my $f, ">", "${folder}/grandchild.next") or die; print $f $$; close $f; rename("${folder}/grandchild.next", "${folder}/grandchild"); exec "sleep", "1000"' &`,
      `echo $$ > "${folder}/line.next" && mv "${folder}/line.next" "${folder}/line"`,
      "exec sleep 1000",
      "",
    ].join("\n"),
  );
  return script;
}
