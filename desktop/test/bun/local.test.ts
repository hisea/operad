import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { delimiter } from "node:path";
import {
  cleanPath,
  ensureLocal,
  findOperad,
  workingFolder,
  type LocalOptions,
  type ServeChild,
} from "../../src/bun/local";
import { LOCAL_CLIENT, runFileOrigin } from "../../src/logic/service";
import type { RunOptions, RunResult } from "../../src/bun/run";
import type { SecretStore } from "../../src/bun/secrets";

const HOME = "/home/me/.operad-next";
const RUN_FILE = `${HOME}/serve.json`;
const LOG = `${HOME}/desktop-serve.log`;
const SERVE = JSON.stringify({ pid: 4242, port: 8766, url: "http://127.0.0.1:8766/mcp" });

function memorySecrets(start: Record<string, string> = {}): SecretStore & { readonly items: Map<string, string> } {
  const items = new Map(Object.entries(start));
  return {
    items,
    get: async (account) => items.get(account),
    set: async (account, secret) => void items.set(account, secret),
    delete: async (account) => void items.delete(account),
  };
}

interface World {
  files: Map<string, string>;
  /** The token the server takes. */
  token: string;
  spawned: { command: readonly string[]; env: Readonly<Record<string, string | undefined>>; cwd: string }[];
  ran: { command: readonly string[]; options: RunOptions | undefined }[];
  waits: number;
}

function options(world: World, overrides: Partial<LocalOptions> = {}): LocalOptions {
  return {
    home: HOME,
    secrets: memorySecrets(),
    operad: async () => ["/usr/local/bin/operad"],
    env: async () => ({ PATH: "/usr/local/bin:/usr/bin" }),
    readText: (path) => world.files.get(path),
    wait: async () => {
      world.waits += 1;
    },
    fetch: async (url, init) => {
      if (!world.files.has(RUN_FILE)) throw new TypeError("connection refused");
      expect(url.startsWith("http://127.0.0.1:8766/v1/")).toBe(true);
      const authorization = new Headers(init.headers).get("authorization");
      return authorization === `Bearer ${world.token}` ? Response.json({ projects: [] }) : Response.json({ message: "no valid token" }, { status: 401 });
    },
    spawn: (command, log, env, cwd) => {
      expect(log).toBe(LOG);
      world.spawned.push({ command, env, cwd });
      return { exited: new Promise<number | null>(() => undefined) };
    },
    run: async (command, runOptions): Promise<RunResult> => {
      world.ran.push({ command, options: runOptions });
      return { code: 0, stdout: `${world.token}\n`, stderr: "" };
    },
    ...overrides,
  };
}

function world(running: boolean): World {
  return { files: new Map(running ? [[RUN_FILE, SERVE]] : []), token: "operad_local", spawned: [], ran: [], waits: 0 };
}

describe("this computer's server", () => {
  test("a running server and a token in the keychain are used as they are", async () => {
    const w = world(true);
    const secrets = memorySecrets({ "http://127.0.0.1:8766": "operad_local" });
    expect(await ensureLocal(options(w, { secrets }))).toEqual({ state: "running", url: "http://127.0.0.1:8766", token: "operad_local" });
    expect(w.spawned).toEqual([]);
    expect(w.ran).toEqual([]);
  });

  test("with no server running it starts operad serve for the home and waits until it answers", async () => {
    const w = world(false);
    const secrets = memorySecrets({ "http://127.0.0.1:8766": "operad_local" });
    let waited = 0;
    const result = await ensureLocal(
      options(w, {
        secrets,
        wait: async () => {
          waited += 1;
          // The server writes its run file on the third look.
          if (waited === 3) w.files.set(RUN_FILE, SERVE);
        },
      }),
    );
    expect(result).toEqual({ state: "running", url: "http://127.0.0.1:8766", token: "operad_local" });
    expect(w.spawned.map((entry) => entry.command)).toEqual([["/usr/local/bin/operad", "serve"]]);
    expect(w.spawned[0]?.env["OPERAD_HOME"]).toBe(HOME);
    expect(w.spawned[0]?.cwd).toBe(homedir());
    expect(waited).toBe(3);
  });

  test("without a token the server takes, it makes the app's token and keeps it in the keychain", async () => {
    const w = world(true);
    const secrets = memorySecrets({ "http://127.0.0.1:8766": "an old one" });
    const result = await ensureLocal(options(w, { secrets }));
    expect(result).toEqual({ state: "running", url: "http://127.0.0.1:8766", token: "operad_local" });
    expect(w.ran.map((entry) => entry.command)).toEqual([["/usr/local/bin/operad", "serve", "token", "--client", LOCAL_CLIENT]]);
    expect(w.ran[0]?.options?.env?.["OPERAD_HOME"]).toBe(HOME);
    expect(w.ran[0]?.options?.cwd).toBe(homedir());
    expect(secrets.items.get("http://127.0.0.1:8766")).toBe("operad_local");
  });

  test("a server that stops as it starts says why, from its log", async () => {
    const w = world(false);
    w.files.set(LOG, "serve: starting\nserve: store: the home is locked by another serve\n");
    let exit: (code: number | null) => void = () => undefined;
    const child: ServeChild = { exited: new Promise((done) => (exit = done)) };
    const result = await ensureLocal(
      options(w, {
        spawn: () => child,
        wait: async () => {
          exit(1);
          await child.exited;
        },
      }),
    );
    expect(result).toEqual({
      state: "failed",
      message: "the server stopped as it started: serve: starting serve: store: the home is locked by another serve",
    });
  });

  test("with no operad and no server it says so", async () => {
    const w = world(false);
    const result = await ensureLocal(options(w, { operad: async () => undefined }));
    expect(result.state).toBe("failed");
    expect(w.spawned).toEqual([]);
  });

  test("the run file gives the server's origin", () => {
    expect(runFileOrigin(SERVE)).toBe("http://127.0.0.1:8766");
    expect(runFileOrigin("not json")).toBeUndefined();
    expect(runFileOrigin(undefined)).toBeUndefined();
  });

  test("operad is the command on the PATH, else this repository's bin/operad.ts", () => {
    expect(findOperad("/a", () => "/a/operad", "/repo/bin/operad.ts", () => true)).toEqual(["/a/operad"]);
    expect(findOperad("/a", () => null, "/repo/bin/operad.ts", () => true)).toEqual([process.execPath, "/repo/bin/operad.ts"]);
    expect(findOperad("/a", () => null, "/repo/bin/operad.ts", () => false)).toBeUndefined();
  });

  test("a relative answer of which is not taken", () => {
    expect(findOperad("/a", () => "bin/operad", "/repo/bin/operad.ts", () => false)).toBeUndefined();
    expect(findOperad("/a", () => "./operad", "/repo/bin/operad.ts", () => true)).toEqual([process.execPath, "/repo/bin/operad.ts"]);
  });

  test("operad runs in the home folder, or in the repository's root when run from source", async () => {
    expect(workingFolder(["/usr/local/bin/operad"], "/home/me")).toBe("/home/me");
    expect(workingFolder([process.execPath, "/repo/bin/operad.ts"], "/home/me")).toBe("/repo");
    const w = world(false);
    w.files.set(RUN_FILE, SERVE);
    await ensureLocal(options(w, { operad: async () => [process.execPath, "/repo/bin/operad.ts"] }));
    expect(w.ran[0]?.options?.cwd).toBe("/repo");
    const started = world(false);
    let looked = 0;
    await ensureLocal(
      options(started, {
        secrets: memorySecrets({ "http://127.0.0.1:8766": "operad_local" }),
        operad: async () => [process.execPath, "/repo/bin/operad.ts"],
        wait: async () => {
          looked += 1;
          started.files.set(RUN_FILE, SERVE);
        },
      }),
    );
    expect(looked).toBe(1);
    expect(started.spawned[0]?.cwd).toBe("/repo");
  });

  test("the login PATH keeps only absolute folders", () => {
    const given = ["/usr/bin", "", ".", "node_modules/.bin", "/opt/homebrew/bin"].join(delimiter);
    expect(cleanPath(given)).toBe(["/usr/bin", "/opt/homebrew/bin"].join(delimiter));
  });
});
