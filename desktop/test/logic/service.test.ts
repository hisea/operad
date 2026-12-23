import { describe, expect, test } from "bun:test";
import {
  ensureService,
  LOCAL_CLIENT,
  serverHome,
  START_GAP_MS,
  START_LIMIT_MS,
  START_TRIES,
  type CommandResult,
  type Keychain,
  type ServicePorts,
} from "../../src/logic/service";
import { OPERAD_TIMEOUT_MS } from "../../src/logic/launchpath";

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
      // The limit of a start never ends unless a test ends it.
      if (ms === START_LIMIT_MS) return new Promise(() => undefined);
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

  test("never installs over a service that runs from somewhere else, and asks nothing", async () => {
    const w = world({});
    const ports: ServicePorts = { ...w.ports, bundled: () => Promise.resolve({ service: "other", restarted: false }) };
    expect(await ensureService(ports, { ask: true })).toEqual({ state: "declined" });
    expect(w.asked).toEqual([]);
    expect(w.ran).toEqual([]);
  });

  test("a service just restarted on a newer server is waited for, not installed again", async () => {
    const w = world({ startsAfter: 4, kept: "t-kept" });
    const ports: ServicePorts = { ...w.ports, bundled: () => Promise.resolve({ service: "app", restarted: true }) };
    expect(await ensureService(ports, { ask: true })).toEqual({ state: "running", url: URL_, token: "t-kept" });
    expect(w.waits()).toBe(4);
    expect(w.asked).toEqual([]);
    expect(w.ran).toEqual([]);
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

  test("gives a token it made to `keep`, and does not store it itself", async () => {
    const w = world({ up: true });
    const given: [string, string][] = [];
    const keep = (server: string, token: string): Promise<void> => {
      given.push([server, token]);
      return Promise.resolve();
    };
    expect(await ensureService(w.ports, { ask: true, keep })).toEqual({ state: "running", url: URL_, token: "t-made" });
    expect(given).toEqual([[URL_, "t-made"]]);
    expect(w.items.size).toBe(0);
  });
});

describe("while the server is started", () => {
  /** The order of the question, the yes and the commands, with a server the app carries. */
  function order(options: Parameters<typeof world>[0], bundled: boolean) {
    const w = world(options);
    const events: string[] = [];
    const ports: ServicePorts = {
      ...w.ports,
      ...(bundled ? { bundled: () => Promise.resolve({ service: "none" as const, restarted: false }) } : {}),
      operad: (args) => {
        events.push(["operad", ...args.slice(0, 2)].join(" "));
        return w.ports.operad(args);
      },
      ask: () => {
        events.push("ask");
        return w.ports.ask();
      },
    };
    return { ports, events };
  }

  test("registers nothing before the person says yes", async () => {
    const o = order({}, false);
    await ensureService(o.ports, { ask: true });
    expect(o.events).toEqual(["ask", "operad serve install", "operad serve token"]);
  });

  // What never answers after a yes, and what is said once the limit is over.
  for (const hung of [
    { what: "the install", message: "the server could not start" },
    { what: "the started server", message: "the server started but does not answer" },
    { what: "the token", message: "the app's token could not be made: no token" },
  ] as const) {
    test(`${hung.what} that never answers ends at the limit, on the app's clock`, async () => {
      const w = world({});
      const never = new Promise<never>(() => undefined);
      let limit: () => void = () => undefined;
      let reached: () => void = () => undefined;
      const stuck = new Promise<void>((done) => (reached = done));
      const hang = () => {
        reached();
        return never;
      };
      const ports: ServicePorts = {
        ...w.ports,
        operad: (args) => {
          if (hung.what === "the install" && args[1] === "install") return hang();
          if (hung.what === "the token" && args[1] === "token") return hang();
          return w.ports.operad(args);
        },
        fetch: (url, init) => (hung.what === "the started server" ? hang() : w.ports.fetch(url, init)),
        wait: (ms) => (ms === START_LIMIT_MS ? new Promise<void>((done) => (limit = done)) : w.ports.wait(ms)),
      };
      const result = ensureService(ports, { ask: true });
      await stuck;
      limit();
      expect(await result).toEqual({ state: "failed", message: hung.message });
    });
  }

  test("a token command that ends after the limit is not kept", async () => {
    const w = world({ startsAfter: 1 });
    let limit: () => void = () => undefined;
    let finishToken: (result: CommandResult) => void = () => undefined;
    let startedToken: () => void = () => undefined;
    const tokenStarted = new Promise<void>((done) => (startedToken = done));
    const ports: ServicePorts = {
      ...w.ports,
      operad: (args) => {
        if (args[1] === "token") {
          startedToken();
          return new Promise<CommandResult>((done) => (finishToken = done));
        }
        return w.ports.operad(args);
      },
      wait: (ms) => (ms === START_LIMIT_MS ? new Promise<void>((done) => (limit = done)) : w.ports.wait(ms)),
    };
    const result = ensureService(ports, { ask: true });
    await tokenStarted;
    limit();
    expect(await result).toEqual({ state: "failed", message: "the app's token could not be made: no token" });
    finishToken({ code: 0, stdout: "t-made\n", stderr: "" });
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(w.items.size).toBe(0);
  });

  test("a custom keep that ends after the limit leaves no token", async () => {
    const w = world({ startsAfter: 1 });
    let limit: () => void = () => undefined;
    let finishKeep: () => void = () => undefined;
    let startedKeep: () => void = () => undefined;
    const keepStarted = new Promise<void>((done) => (startedKeep = done));
    const keep = async (server: string, token: string): Promise<void> => {
      startedKeep();
      await new Promise<void>((done) => (finishKeep = done));
      await w.ports.keychain.set(server, token);
    };
    const ports: ServicePorts = {
      ...w.ports,
      wait: (ms) => (ms === START_LIMIT_MS ? new Promise<void>((done) => (limit = done)) : w.ports.wait(ms)),
    };
    const result = ensureService(ports, { ask: true, keep });
    await keepStarted;
    limit();
    expect(await result).toEqual({ state: "failed", message: "the app's token could not be made: no token" });
    finishKeep();
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(w.items.size).toBe(0);
  });

  test("the limit of a yes is longer than the install, the tries after it and the token command may take", () => {
    expect(START_LIMIT_MS).toBeGreaterThan(OPERAD_TIMEOUT_MS * 2 + START_GAP_MS * START_TRIES);
  });

  test("runs the carried copy's operad once beside the question, with nothing to do", async () => {
    const o = order({}, true);
    await ensureService(o.ports, { ask: true });
    expect(o.events).toEqual(["operad", "ask", "operad serve install", "operad serve token"]);
  });

  test("registers nothing after a no, or when it may not ask", async () => {
    const no = order({ answer: false }, true);
    await ensureService(no.ports, { ask: true });
    expect(no.events).toEqual(["operad", "ask"]);
    const quiet = order({}, true);
    await ensureService(quiet.ports, { ask: false });
    expect(quiet.events).toEqual([]);
  });

  test("a first run that fails changes nothing", async () => {
    const w = world({});
    const ports: ServicePorts = {
      ...w.ports,
      bundled: () => Promise.resolve({ service: "none", restarted: false }),
      operad: (args) => (args.length === 0 ? Promise.reject(new Error("cannot run")) : w.ports.operad(args)),
    };
    expect(await ensureService(ports, { ask: true })).toEqual({ state: "running", url: URL_, token: "t-made" });
  });

  test("looks every 50 ms, and gives a started server 10 seconds", () => {
    expect(START_GAP_MS).toBe(50);
    expect(START_GAP_MS * START_TRIES).toBe(10_000);
  });
});

describe("serverHome", () => {
  test("is OPERAD_HOME, else .operad in the home folder", () => {
    expect(serverHome("/srv/operad", "/Users/a", "macos")).toBe("/srv/operad");
    expect(serverHome(undefined, "/Users/a", "macos")).toBe("/Users/a/.operad");
    expect(serverHome("", "C:\\Users\\a", "windows")).toBe("C:\\Users\\a\\.operad");
  });
});
