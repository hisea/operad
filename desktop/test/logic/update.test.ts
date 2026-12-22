// The app's update checks (src/logic/update.ts) on a fake updater and a manual clock.
import { expect, test } from "bun:test";
import { UPDATE_CHECK_MS, UpdateChecker, updateFeedUrl, type ReadyUpdate, type UpdateClock, type UpdaterPort } from "../../src/logic/update";

function manualClock(): UpdateClock & { advance(ms: number): void; pending(): number } {
  let now = 0;
  let next = 0;
  const timers = new Map<number, { at: number; tick: () => void }>();
  return {
    setTimeout: (tick, ms) => {
      next += 1;
      timers.set(next, { at: now + ms, tick });
      return next;
    },
    clearTimeout: (handle) => void timers.delete(handle as number),
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.tick();
      }
    },
    pending: () => timers.size,
  };
}

interface Fake extends UpdaterPort {
  readonly calls: string[];
  code: { version: string; build: number } | null;
  app: { version: string; canInstall: boolean } | null;
  failCheck: boolean;
  failDownload: boolean;
}

function fakeUpdater(): Fake {
  const calls: string[] = [];
  const fake: Fake = {
    calls,
    code: null,
    app: null,
    failCheck: false,
    failDownload: false,
    async checkForPackage(url) {
      calls.push(`package? ${url}`);
      if (fake.failCheck) throw new Error("the manifest's signature is not valid");
      return fake.code;
    },
    async downloadPackage() {
      calls.push("download package");
      if (fake.failDownload) throw new Error("the package is refused");
    },
    async restartToPackage() {
      calls.push("restart to package");
    },
    async checkForUpdate(url) {
      calls.push(`app? ${url}`);
      return fake.app;
    },
    async downloadUpdate() {
      calls.push("download app");
    },
    async installAndRestart() {
      calls.push("install and restart");
    },
  };
  return fake;
}

function checker(updater: Fake, server: () => string | undefined = () => "http://127.0.0.1:8766") {
  const clock = manualClock();
  const offered: ReadyUpdate[] = [];
  const logged: string[] = [];
  const it = new UpdateChecker({ updater, server, clock, ready: (update) => offered.push(update), log: (line) => logged.push(line) });
  return { it, clock, offered, logged };
}

test("the manifest is at /updates/desktop/latest.json of the server in use, on 127.0.0.1 or the tailnet name", () => {
  expect(updateFeedUrl("http://127.0.0.1:8766")).toBe("http://127.0.0.1:8766/updates/desktop/latest.json");
  expect(updateFeedUrl("https://mac.tail1234.ts.net/")).toBe("https://mac.tail1234.ts.net/updates/desktop/latest.json");
  expect(updateFeedUrl("https://mac.tail1234.ts.net/v1")).toBe("https://mac.tail1234.ts.net/updates/desktop/latest.json");
  expect(updateFeedUrl("file:///tmp/x")).toBeUndefined();
  expect(updateFeedUrl("not a url")).toBeUndefined();
});

test("a new build of the code is downloaded and offered, and the restart runs it", async () => {
  const updater = fakeUpdater();
  updater.code = { version: "0.7.12", build: 12 };
  updater.app = { version: "0.7.12", canInstall: true };
  const t = checker(updater);
  await t.it.check();
  expect(updater.calls).toEqual(["package? http://127.0.0.1:8766/updates/desktop/latest.json", "download package"]);
  expect(t.offered).toEqual([{ kind: "package", version: "0.7.12", build: 12 }]);
  await t.it.restart();
  expect(updater.calls.at(-1)).toBe("restart to package");
});

test("a new whole app is taken when there is no package for this app, and the restart installs it", async () => {
  const updater = fakeUpdater();
  updater.app = { version: "0.7.20", canInstall: true };
  const t = checker(updater);
  await t.it.check();
  expect(updater.calls.slice(1)).toEqual(["app? http://127.0.0.1:8766/updates/desktop/latest.json", "download app"]);
  expect(t.it.ready()).toEqual({ kind: "app", version: "0.7.20" });
  await t.it.restart();
  expect(updater.calls.at(-1)).toBe("install and restart");
});

test("nothing is offered when the app cannot replace itself, when there is nothing new, or with no server", async () => {
  const updater = fakeUpdater();
  updater.app = { version: "0.7.20", canInstall: false };
  const t = checker(updater);
  await t.it.check();
  updater.app = null;
  await t.it.check();
  expect(t.offered).toEqual([]);
  expect(updater.calls.filter((call) => call.startsWith("download"))).toEqual([]);
  const none = fakeUpdater();
  await checker(none, () => undefined).it.check();
  expect(none.calls).toEqual([]);
  await t.it.restart();
  expect(updater.calls.some((call) => call.includes("restart"))).toBe(false);
});

test("a check that fails or a download that is refused offers nothing, says why, and the next check tries again", async () => {
  const updater = fakeUpdater();
  updater.failCheck = true;
  const t = checker(updater);
  await t.it.check();
  expect(t.logged).toEqual(["update: the manifest's signature is not valid"]);
  updater.failCheck = false;
  updater.code = { version: "0.7.12", build: 12 };
  updater.failDownload = true;
  await t.it.check();
  expect(t.logged.at(-1)).toBe("update: the package is refused");
  expect(t.offered).toEqual([]);
  updater.failDownload = false;
  await t.it.check();
  expect(t.offered).toHaveLength(1);
});

test("checks at the start and every hour, one check at a time, and stops once an update waits", async () => {
  const updater = fakeUpdater();
  const t = checker(updater);
  const checks = (): number => updater.calls.filter((call) => call.startsWith("package?")).length;
  // Only start() and the clock start checks here: `settled` waits for the one that runs and starts none.
  t.it.start();
  expect(checks()).toBe(1);
  await t.it.settled();
  expect(checks()).toBe(1);
  t.clock.advance(UPDATE_CHECK_MS - 1);
  expect(checks()).toBe(1);
  t.clock.advance(1);
  expect(checks()).toBe(2);
  await t.it.settled();
  t.clock.advance(UPDATE_CHECK_MS);
  expect(checks()).toBe(3);
  await t.it.settled();
  updater.code = { version: "0.7.13", build: 13 };
  t.clock.advance(UPDATE_CHECK_MS);
  expect(checks()).toBe(4);
  await t.it.settled();
  expect(t.offered).toHaveLength(1);
  const asked = updater.calls.length;
  t.clock.advance(UPDATE_CHECK_MS);
  await t.it.settled();
  expect(updater.calls).toHaveLength(asked);
  t.it.dispose();
  expect(t.clock.pending()).toBe(0);
});

test("a check while one runs joins it", async () => {
  const updater = fakeUpdater();
  const t = checker(updater);
  const first = t.it.check();
  const second = t.it.check();
  await Promise.all([first, second]);
  expect(updater.calls.filter((call) => call.startsWith("package?"))).toHaveLength(1);
});

test("connecting to a server checks it at once, also when the start found no server", async () => {
  const updater = fakeUpdater();
  let server: string | undefined;
  const t = checker(updater, () => server);
  t.it.start();
  await t.it.settled();
  expect(updater.calls).toEqual([]);
  server = "https://mac.tail1234.ts.net";
  updater.code = { version: "0.7.14", build: 14 };
  const connecting = t.it.connected();
  expect(updater.calls).toEqual(["package? https://mac.tail1234.ts.net/updates/desktop/latest.json"]);
  await connecting;
  expect(t.offered).toEqual([{ kind: "package", version: "0.7.14", build: 14 }]);
  t.it.dispose();
});

test("a server with an empty feed offers nothing and logs nothing, hour after hour; another failure is still logged", async () => {
  const updater = fakeUpdater();
  const empty = async (): Promise<never> => {
    throw new Error("HTTP 404");
  };
  updater.checkForPackage = empty;
  updater.checkForUpdate = empty;
  const { it, clock, offered, logged } = checker(updater);
  it.start();
  await it.settled();
  clock.advance(UPDATE_CHECK_MS);
  await it.settled();
  expect(offered).toEqual([]);
  expect(logged).toEqual([]);
  updater.checkForPackage = async () => {
    throw new Error("HTTP 503");
  };
  await it.check();
  expect(logged).toEqual(["update: HTTP 503"]);
});
