import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../src/cli/main.ts";
import { EARLIER_NODE_SERVICE_LABEL } from "../../src/cli/earlier-names.ts";
import { nodeMain, NODE_SERVICE_LABEL } from "../../src/cli/node.ts";
import { BACKOFF_MAX_MS, OPEN_TIMEOUT_MS, runDaemon } from "../../src/cli/node-daemon.ts";
import { realServiceHost } from "../../src/cli/service.ts";
import { createJoinCode, listNodeKeys, loadServerKey, removeNodeKey, useJoinCode, type ServerKey } from "../../src/connection/node-keys.ts";
import { makeKeyPair, publicKeyOf } from "../../src/connection/node-crypto.ts";
import { startNodeLink, type NodeLink } from "../../src/connection/node-link.ts";
import { openStore, type Store } from "../../src/store/index.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

interface Server {
  readonly url: string;
  readonly store: Store;
  readonly key: ServerKey;
  readonly link: NodeLink;
  readonly commit: string;
  readonly logged: string[];
  now: number;
  stop(): Promise<void>;
}

async function server(): Promise<Server> {
  const root = await tempRoot("operad-server-");
  const source = join(root, "source");
  mkdirSync(source);
  const git = (...args: string[]): string => {
    const done = Bun.spawnSync({ cmd: ["git", "-C", source, ...args], stdout: "pipe", stderr: "pipe" });
    if (done.exitCode !== 0) throw new Error(done.stderr.toString());
    return done.stdout.toString().trim();
  };
  git("init", "-q");
  mkdirSync(join(source, "bin"));
  writeFileSync(join(source, "bin", "operad.ts"), "// the server's version\n");
  git("add", ".");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "one");
  const commit = git("rev-parse", "HEAD");
  const store = openStore({ path: join(root, "store.sqlite") });
  const key = loadServerKey(root);
  const logged: string[] = [];
  const state = { now: 1_000_000 };
  const link = startNodeLink({ store, key, version: { commit, root: source }, clock: manualClock(), now: () => state.now, log: (line) => void logged.push(line) });
  const listener = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => link.answer(request, () => undefined) });
  return {
    url: `http://127.0.0.1:${listener.port}`,
    store,
    key,
    link,
    commit,
    logged,
    get now() {
      return state.now;
    },
    set now(value: number) {
      state.now = value;
    },
    async stop() {
      link.stop();
      await listener.stop(true);
      store.close();
    },
  };
}

/** A folder of fake `systemctl` and `loginctl` that write what they were asked to a log. */
async function fakeTools(names: readonly string[] = ["systemctl", "loginctl"]): Promise<{ readonly path: string; readonly calls: () => string[] }> {
  const root = await tempRoot("operad-fake-bin-");
  const log = join(root, "calls.log");
  for (const name of names) {
    const file = join(root, name);
    writeFileSync(file, `#!/bin/sh\necho "${name} $*" >> "${log}"\n`);
    chmodSync(file, 0o755);
  }
  return {
    path: `${root}:/usr/bin:/bin`,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
  };
}

function collector(): { readonly io: { write(text: string): void; error(text: string): void }; readonly out: () => string } {
  let text = "";
  return {
    io: {
      write: (more) => {
        text += more;
      },
      error: (more) => {
        text += more;
      },
    },
    out: () => text,
  };
}

/** No program of this machine is asked what it has. */
const agentVersions = () => Promise.resolve({ claude: "2.1.355" });

describe("operad node join", () => {
  test("registers the node's key, takes the server's version and installs a user service with systemd", async () => {
    const s = await server();
    const tools = await fakeTools();
    const dir = join(await tempRoot("operad-node-"), "node");
    const units = await tempRoot("operad-units-");
    const env = { PATH: tools.path, OPERAD_SERVICE_DIR: units, USER: "tester" };
    const { code } = createJoinCode(s.store, "linux", s.now);
    const said = collector();
    const status = await nodeMain(["join", s.url, "--code", code, "--fingerprint", s.key.fingerprint, "--dir", dir], env, {
      io: said.io,
      platform: "linux",
      host: realServiceHost("linux", env),
      agentVersions,
    });
    expect(said.out()).not.toContain("operad:");
    expect(status).toBe(0);
    // The private key stays on the node, of mode 600, in a folder of mode 700; the server has only the public key.
    const pem = readFileSync(join(dir, "node-key.pem"), "utf8");
    expect(pem).toContain("PRIVATE KEY");
    expect(statSync(join(dir, "node-key.pem")).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(said.out()).not.toContain(pem.split("\n")[1] ?? "-");
    expect(JSON.stringify(s.store.readSync())).not.toContain("PRIVATE KEY");
    // Its connection says what it has, as the daemon's does.
    expect(s.logged.filter((line) => line.startsWith("worker node linux: online"))).toEqual([`worker node linux: online, version unknown (the server runs ${s.commit.slice(0, 12)}), with claude 2.1.355`]);
    expect(listNodeKeys(s.store).map((key) => key.node)).toEqual(["linux"]);
    expect(JSON.parse(readFileSync(join(dir, "node.json"), "utf8"))).toEqual({
      $schema: "https://operad.io/schemas/node.schema.json",
      server: s.url,
      node: "linux",
      serverKey: s.key.publicKey,
    });
    // The server's version is in `current`, with its commit beside it.
    expect(readFileSync(join(dir, "current", "bin", "operad.ts"), "utf8")).toBe("// the server's version\n");
    expect(readFileSync(join(dir, "current", "OPERAD_COMMIT"), "utf8").trim()).toBe(s.commit);
    // The unit starts the daemon from `current`, again whenever it ends.
    const unit = readFileSync(join(units, `${NODE_SERVICE_LABEL}.service`), "utf8");
    expect(unit).toContain(`ExecStart=${process.execPath} ${join(dir, "current", "bin", "operad.ts")} node run --dir ${dir}`);
    expect(unit).toContain("Restart=always");
    expect(unit).toContain("Description=operad worker node daemon");
    expect(tools.calls()).toEqual([
      "loginctl enable-linger tester",
      "systemctl --user daemon-reload",
      `systemctl --user enable --now ${NODE_SERVICE_LABEL}.service`,
      `systemctl --user restart ${NODE_SERVICE_LABEL}.service`,
    ]);
    await s.stop();
  });

  test("a new code in a folder that joined before, after the node was removed, registers a new key there", async () => {
    const s = await server();
    const tools = await fakeTools();
    const dir = join(await tempRoot("operad-node-"), "node");
    const env = { PATH: tools.path, OPERAD_SERVICE_DIR: await tempRoot("operad-units-"), USER: "tester" };
    const options = { agentVersions, io: collector().io, platform: "linux" as const, host: realServiceHost("linux", env) };
    const first = createJoinCode(s.store, "linux", s.now).code;
    expect(await nodeMain(["join", s.url, "--code", first, "--fingerprint", s.key.fingerprint, "--dir", dir], env, options)).toBe(0);
    const oldPem = readFileSync(join(dir, "node-key.pem"), "utf8");
    const oldKey = listNodeKeys(s.store)[0]?.publicKey;
    removeNodeKey(s.store, "linux");
    const second = createJoinCode(s.store, "linux", s.now).code;
    const said = collector();
    expect(await nodeMain(["join", s.url, "--code", second, "--fingerprint", s.key.fingerprint, "--dir", dir], env, { ...options, io: said.io })).toBe(0);
    expect(said.out()).toContain(`joined ${s.url} as linux`);
    const newPem = readFileSync(join(dir, "node-key.pem"), "utf8");
    expect(newPem).not.toBe(oldPem);
    expect(statSync(join(dir, "node-key.pem")).mode & 0o777).toBe(0o600);
    const keys = listNodeKeys(s.store);
    expect(keys.map((key) => key.node)).toEqual(["linux"]);
    expect(keys[0]?.publicKey).not.toBe(oldKey);
    expect(keys[0]?.publicKey).toBe(publicKeyOf(newPem));
    await s.stop();
  });

  test("on a Mac installs a LaunchAgent that runs the daemon from current and logs to daemon.log, with no lingering", async () => {
    const s = await server();
    const tools = await fakeTools(["launchctl", "loginctl"]);
    const dir = join(await tempRoot("operad-node-"), "node");
    const agents = await tempRoot("operad-agents-");
    const env = { PATH: tools.path, OPERAD_SERVICE_DIR: agents, USER: "tester" };
    const { code } = createJoinCode(s.store, "mini", s.now);
    const said = collector();
    const status = await nodeMain(["join", s.url, "--code", code, "--fingerprint", s.key.fingerprint, "--dir", dir], env, {
      io: said.io,
      platform: "darwin",
      host: realServiceHost("darwin", env),
      agentVersions,
    });
    expect(said.out()).not.toContain("operad:");
    expect(status).toBe(0);
    expect(said.out()).toContain(`the service ${NODE_SERVICE_LABEL} runs the daemon (it starts when you log in)`);
    const plist = readFileSync(join(agents, `${NODE_SERVICE_LABEL}.plist`), "utf8");
    const program = [...plist.matchAll(/<string>([^<]*)<\/string>/g)].map((match) => match[1]);
    expect(program).toContain(join(dir, "current", "bin", "operad.ts"));
    const at = program.indexOf(join(dir, "current", "bin", "operad.ts"));
    expect(program.slice(at - 1, at + 5)).toEqual([process.execPath, join(dir, "current", "bin", "operad.ts"), "node", "run", "--dir", dir]);
    expect(plist).toContain(`<string>${join(dir, "daemon.log")}</string>`);
    expect(plist).not.toContain("serve.log");
    expect(plist).toContain("<key>KeepAlive</key>\n  <true/>");
    const uid = process.getuid?.() ?? 0;
    expect(tools.calls()).toEqual([
      `launchctl bootout gui/${uid}/${NODE_SERVICE_LABEL}`,
      `launchctl bootstrap gui/${uid} ${join(agents, `${NODE_SERVICE_LABEL}.plist`)}`,
    ]);
    await s.stop();
  });

  test("refuses a server whose key has another fingerprint, and writes nothing", async () => {
    const s = await server();
    const tools = await fakeTools();
    const dir = join(await tempRoot("operad-node-"), "node");
    const { code } = createJoinCode(s.store, "linux", s.now);
    const said = collector();
    const other = loadServerKey(await tempRoot());
    const status = await nodeMain(["join", s.url, "--code", code, "--fingerprint", other.fingerprint, "--dir", dir], { PATH: tools.path }, {
      io: said.io,
      platform: "linux",
      host: realServiceHost("linux", { PATH: tools.path }),
    });
    expect(status).toBe(1);
    expect(said.out()).toContain(`shows key ${s.key.fingerprint}, not ${other.fingerprint}`);
    expect(existsSync(dir)).toBe(false);
    expect(listNodeKeys(s.store)).toEqual([]);
    expect(tools.calls()).toEqual([]);
    // The code was not spent: the right fingerprint still joins with it.
    expect(useJoinCode(s.store, code, makeKeyPair().publicKey, s.now).node).toBe("linux");
    await s.stop();
  });

  test("a used join code is refused and nothing is written", async () => {
    const s = await server();
    const tools = await fakeTools();
    const dir = join(await tempRoot("operad-node-"), "node");
    const { code } = createJoinCode(s.store, "linux", s.now);
    useJoinCode(s.store, code, makeKeyPair().publicKey, s.now);
    const said = collector();
    const status = await nodeMain(["join", s.url, "--code", code, "--fingerprint", s.key.fingerprint, "--dir", dir], { PATH: tools.path }, {
      io: said.io,
      platform: "linux",
      host: realServiceHost("linux", { PATH: tools.path }),
    });
    expect(status).toBe(1);
    expect(said.out()).toContain("the server refused to join: the join code is not known or was used already");
    expect(existsSync(dir)).toBe(false);
    expect(tools.calls()).toEqual([]);
    await s.stop();
  });

  test("plain http to another machine is refused before anything is sent", async () => {
    const said = collector();
    const status = await nodeMain(["join", "http://192.168.1.20:8766", "--code", "ABCDE-FGHJK", "--fingerprint", "SHA256:x"], { PATH: "/usr/bin:/bin" }, {
      io: said.io,
      platform: "linux",
    });
    expect(status).toBe(2);
    expect(said.out()).toContain("plain http is refused");
  });
});

describe("operad serve join-code", () => {
  test("prints a code that works once, the server key's fingerprint and the command for the node", async () => {
    const home = await tempRoot("operad-home-");
    const said = collector();
    const status = await main(["serve", "join-code", "--node", "linux"], {}, { home, io: said.io, now: () => 5_000 });
    expect(status).toBe(0);
    const key = loadServerKey(home);
    const code = /join code ([A-Z2-9]{5}-[A-Z2-9]{5}) \(for linux; it works once, for 10 minutes\)/.exec(said.out())?.[1];
    expect(code).toBeDefined();
    expect(said.out()).toContain(`server key ${key.fingerprint}`);
    expect(said.out()).toContain(`node join https://<this server's name>.<tailnet>.ts.net --code ${code} --fingerprint ${key.fingerprint}`);
    const store = openStore({ path: join(home, "store.sqlite") });
    expect(useJoinCode(store, code ?? "", makeKeyPair().publicKey, 5_001).node).toBe("linux");
    store.close();
  });
});

describe("the daemon's backoff", () => {
  test("waits longer after each failure, up to a minute, says the tailnet may be down, and never falls back", async () => {
    const free = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const url = `http://127.0.0.1:${free.port}`;
    await free.stop(true);
    const clock = manualClock();
    const lines: string[] = [];
    const stop = new AbortController();
    const ended = runDaemon({
      dir: await tempRoot(),
      config: { server: url, node: "linux", serverKey: makeKeyPair().publicKey },
      privatePem: makeKeyPair().privatePem,
      commit: undefined,
      clock,
      log: (line) => void lines.push(line),
      signal: stop.signal,
      agentVersions: () => Promise.resolve({}),
    });
    const waits: number[] = [];
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await clock.when(() => clock.timers.some((timer) => timer.live && timer.ms !== OPEN_TIMEOUT_MS));
      const backoff = clock.timers.find((timer) => timer.live && timer.ms !== OPEN_TIMEOUT_MS);
      waits.push(backoff?.ms ?? -1);
      clock.fireTimeoutsOf(backoff?.ms ?? -1);
    }
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, BACKOFF_MAX_MS, BACKOFF_MAX_MS]);
    expect(lines[0]).toStartWith(`cannot reach the server at ${url} (is the tailnet up on this machine?):`);
    expect(lines[1]).toBe("trying again in 1s");
    stop.abort();
    expect(await ended).toEqual({ kind: "stopped" });
  });
});

describe("a node that has the service of the earlier name", () => {
  async function joined() {
    const s = await server();
    const tools = await fakeTools();
    const dir = join(await tempRoot("operad-node-"), "node");
    const units = await tempRoot("operad-units-");
    const env = { PATH: tools.path, OPERAD_SERVICE_DIR: units, USER: "tester" };
    const host = realServiceHost("linux", env);
    const old = join(units, `${EARLIER_NODE_SERVICE_LABEL}.service`);
    const unit = `[Service]\nExecStart=bun operad.ts node run --dir ${dir}\n`;
    writeFileSync(old, unit);
    const { code } = createJoinCode(s.store, "linux", s.now);
    const args = ["join", s.url, "--code", code, "--fingerprint", s.key.fingerprint, "--dir", dir];
    expect(await nodeMain(args, env, { io: collector().io, platform: "linux", host, agentVersions })).toBe(0);
    return { s, tools, dir, env, host, old, unit };
  }

  test("join removes it before the new one is installed", async () => {
    const at = await joined();
    expect(existsSync(at.old)).toBe(false);
    expect(at.tools.calls()).toContain(`systemctl --user disable --now ${EARLIER_NODE_SERVICE_LABEL}.service`);
    await at.s.stop();
  });

  test("the daemon it runs moves to the new one and ends", async () => {
    const at = await joined();
    writeFileSync(at.old, at.unit);
    const said = collector();
    const status = await nodeMain(["run", "--dir", at.dir], at.env, {
      io: said.io,
      platform: "linux",
      host: at.host,
      agentVersions,
      serviceLabel: () => EARLIER_NODE_SERVICE_LABEL,
    });
    expect(status).toBe(0);
    expect(said.out()).toContain(`moving from the service ${EARLIER_NODE_SERVICE_LABEL} to ${NODE_SERVICE_LABEL}`);
    expect(at.tools.calls().at(-1)).toBe(`systemctl --user start --no-block ${NODE_SERVICE_LABEL}.service`);
    await at.s.stop();
  });

  test("a daemon under a service whose label is not its own stays on it and says so, and one a person started writes nothing", async () => {
    const at = await joined();
    for (const [platform, env, stays] of [
      ["linux", { ...at.env, INVOCATION_ID: "1f8a" }, true],
      ["linux", at.env, false],
      ["darwin", { ...at.env, XPC_SERVICE_NAME: "com.example.other" }, true],
      ["darwin", { ...at.env, XPC_SERVICE_NAME: "0" }, false],
      ["darwin", at.env, false],
    ] as const) {
      const stop = new AbortController();
      stop.abort();
      const said = collector();
      expect(
        await nodeMain(["run", "--dir", at.dir], env, {
          io: said.io,
          platform,
          host: at.host,
          agentVersions,
          serviceLabel: () => undefined,
          signal: stop.signal,
        }),
      ).toBe(0);
      const lines = said.out().trim().split("\n").filter((line) => line.length > 0);
      if (stays) {
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain("stays on its service");
      } else {
        expect(lines).toEqual([]);
      }
    }
    await at.s.stop();
  });
});
