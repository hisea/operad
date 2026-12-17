import { describe, expect, test } from "bun:test";
import {
  absoluteFoldersOnly,
  ensureService,
  LOCAL_CLIENT,
  serverHome,
  START_GAP_MS,
  START_TRIES,
  type CommandResult,
  type Keychain,
  type ServicePorts,
} from "../../src/logic/service";

const URL_ = "http://127.0.0.1:8766";
const SERVE = JSON.stringify({ url: URL_, pid: 1 });

/** A computer whose server answers once `up` is true and takes the tokens in `takes`. */
function world(options: { up?: boolean; answer?: boolean; kept?: string; made?: CommandResult; installed?: CommandResult; startsAfter?: number }) {
  let up = options.up ?? false;
  let waits = 0;
  const ran: (readonly string[])[] = [];
  const asked: number[] = [];
  const items = new Map<string, string>(options.kept === undefined ? [] : [[URL_, options.kept]]);
  const takes = new Set(["t-kept", "t-made"]);
  const keychain: Keychain = {
    get: (server) => Promise.resolve(items.get(server) ?? null),
    set: (server, token) => {
      items.set(server, token);
      return Promise.resolve();
    },
    delete: (server) => {
      items.delete(server);
      return Promise.resolve();
    },
  };
  const ports: ServicePorts = {
    readServeFile: () => Promise.resolve(up ? SERVE : undefined),
    operad: (args) => {
      ran.push(args);
      if (args[1] === "install") {
        const result = options.installed ?? { code: 0, stdout: "installed", stderr: "" };
        if (result.code === 0 && options.startsAfter === undefined) up = true;
        return Promise.resolve(result);
      }
      return Promise.resolve(options.made ?? { code: 0, stdout: "t-made\n", stderr: "" });
    },
    ask: () => {
      asked.push(1);
      return Promise.resolve(options.answer ?? true);
    },
    keychain,
    fetch: (url, init) => {
      if (!up) return Promise.reject(new Error("connection refused"));
      const auth = new Headers(init.headers).get("authorization");
      if (auth === null) return Promise.resolve(new Response("{}", { status: 401 }));
      const token = auth.replace("Bearer ", "");
      expect(url.startsWith(`${URL_}/v1/`)).toBe(true);
      return Promise.resolve(takes.has(token) ? Response.json({ projects: [] }) : Response.json({ message: "bad token" }, { status: 401 }));
    },
    wait: (ms) => {
      expect(ms).toBe(START_GAP_MS);
      waits += 1;
      if (options.startsAfter !== undefined && waits >= options.startsAfter) up = true;
      return Promise.resolve();
    },
  };
  return { ports, ran, asked, items, waits: () => waits };
}

describe("ensureService", () => {
  test("uses the server that answers and the token the keychain keeps, asking nothing", async () => {
    const w = world({ up: true, kept: "t-kept" });
    expect(await ensureService(w.ports, { ask: true })).toEqual({ state: "running", url: URL_, token: "t-kept" });
    expect(w.ran).toEqual([]);
    expect(w.asked).toEqual([]);
  });

  test("when none answers, asks once, registers the service and waits for it to answer", async () => {
    const w = world({ startsAfter: 3 });
    expect(await ensureService(w.ports, { ask: true })).toEqual({ state: "running", url: URL_, token: "t-made" });
    expect(w.asked).toEqual([1]);
    expect(w.ran).toEqual([["serve", "install"], ["serve", "token", "--client", LOCAL_CLIENT]]);
    expect(w.waits()).toBe(3);
    expect(w.items.get(URL_)).toBe("t-made");
  });

  test("never runs operad serve itself", async () => {
    const w = world({});
    await ensureService(w.ports, { ask: true });
    expect(w.ran.some((args) => args.length === 1 && args[0] === "serve")).toBe(false);
  });

  test("registers nothing when the person says no, or when it may not ask", async () => {
    const no = world({ answer: false });
    expect(await ensureService(no.ports, { ask: true })).toEqual({ state: "declined" });
    expect(no.ran).toEqual([]);
    const quiet = world({});
    expect(await ensureService(quiet.ports, { ask: false })).toEqual({ state: "declined" });
    expect(quiet.asked).toEqual([]);
    expect(quiet.ran).toEqual([]);
  });

  test("says why when the service cannot be registered, or never answers", async () => {
    const refused = world({ installed: { code: 1, stdout: "", stderr: "operad: launchctl failed\n" } });
    expect(await ensureService(refused.ports, { ask: true })).toEqual({
      state: "failed",
      message: "the server could not start: operad: launchctl failed",
    });
    const silent = world({ startsAfter: START_TRIES + 1 });
    expect(await ensureService(silent.ports, { ask: true })).toEqual({ state: "failed", message: "the server started but does not answer" });
    expect(silent.waits()).toBe(START_TRIES);
  });

  test("says so when this computer has no operad", async () => {
    const w = world({});
    const ports: ServicePorts = { ...w.ports, operad: () => Promise.resolve(undefined) };
    expect(await ensureService(ports, { ask: true })).toEqual({
      state: "failed",
      message: "operad is not installed on this computer, and no server answers",
    });
  });

  test("makes a new token when the kept one is refused, and keeps only one the server takes", async () => {
    const w = world({ up: true, kept: "t-old" });
    expect(await ensureService(w.ports, { ask: true })).toEqual({ state: "running", url: URL_, token: "t-made" });
    expect(w.items.get(URL_)).toBe("t-made");
    const bad = world({ up: true, made: { code: 0, stdout: "t-wrong\n", stderr: "" } });
    expect(await ensureService(bad.ports, { ask: true })).toEqual({
      state: "failed",
      message: "the app's token could not be made: the server refused it",
    });
    expect(bad.items.size).toBe(0);
  });
});

describe("absoluteFoldersOnly", () => {
  test("takes a PATH of absolute folders only", () => {
    expect(absoluteFoldersOnly("/usr/bin:/opt/homebrew/bin", "macos")).toBe(true);
    expect(absoluteFoldersOnly("/usr/bin::/bin", "macos")).toBe(false);
    expect(absoluteFoldersOnly("/usr/bin:bin", "macos")).toBe(false);
    expect(absoluteFoldersOnly(".:/usr/bin", "linux")).toBe(false);
    expect(absoluteFoldersOnly("", "macos")).toBe(false);
    expect(absoluteFoldersOnly("C:\\Windows;C:\\Tools", "windows")).toBe(true);
    expect(absoluteFoldersOnly("C:\\Windows;tools", "windows")).toBe(false);
  });
});

describe("serverHome", () => {
  test("is OPERAD_HOME, else .operad-next in the home folder", () => {
    expect(serverHome("/srv/operad", "/Users/a", "macos")).toBe("/srv/operad");
    expect(serverHome(undefined, "/Users/a", "macos")).toBe("/Users/a/.operad-next");
    expect(serverHome("", "C:\\Users\\a", "windows")).toBe("C:\\Users\\a\\.operad-next");
  });
});
