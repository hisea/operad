import { describe, expect, test } from "bun:test";
import { OperadApiError, type TailnetStatus } from "../../src/api/operad-api";
import { ChangeHub, type Change, type ReadClock } from "../../src/logic/changes";
import { computerOf, rowsOf, settingOf, TailnetNode, touchesLogin, type TailnetClient, type TailnetView } from "../../src/logic/tailnetpage";
import { listedSections } from "../../src/logic/settingspage";
import { setWordsLanguage } from "../../src/logic/words";

const OFF: TailnetStatus = { enabled: false, state: "stopped" };
const RUNNING: TailnetStatus = { enabled: true, state: "running", hostname: "operad-studio", address: "100.101.14.7" };

/** A promise the test settles by hand. */
function later<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** A clock the test moves by hand. */
class Clock implements ReadClock {
  now = 0;
  private next = 1;
  private readonly timers = new Map<number, { at: number; tick: () => void }>();
  setTimeout(tick: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.now + ms, tick });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  advance(ms: number): void {
    this.now += ms;
    for (const [id, timer] of [...this.timers]) {
      if (timer.at <= this.now) {
        this.timers.delete(id);
        timer.tick();
      }
    }
  }
  get pending(): number {
    return this.timers.size;
  }
}

function node(client: Partial<TailnetClient>): { node: TailnetNode; views: TailnetView[] } {
  const views: TailnetView[] = [];
  const full: TailnetClient = {
    readTailnetSettings: () => Promise.reject(new Error("unexpected read")),
    writeTailnetSettings: () => Promise.reject(new Error("unexpected write")),
    logOutTailnet: () => Promise.reject(new Error("unexpected log out")),
    ...client,
  };
  return { node: new TailnetNode(full, (view) => views.push(view)), views };
}

describe("the setting", () => {
  test("is read once, and the section is listed only after the server answered", async () => {
    const { node: made } = node({ readTailnetSettings: () => Promise.resolve(RUNNING) });
    expect(made.current().available).toBe(false);
    expect(listedSections(made.current().available)).not.toContain("tailnet");
    await made.read();
    expect(made.current().available).toBe(true);
    expect(made.current().setting).toEqual({ enabled: true, state: "running", hostname: "operad-studio", address: "100.101.14.7" });
    expect(listedSections(true)).toEqual(["language", "theme", "fonts", "tailnet"]);
  });

  test("a server from before the routes leaves the section out and says nothing", async () => {
    const { node: made } = node({ readTailnetSettings: () => Promise.reject(new OperadApiError(404, "the server answered 404")) });
    await made.read();
    expect(made.current()).toEqual({ available: false, setting: undefined, busy: false, refusal: undefined });
  });

  test("a later failed read keeps what is shown", async () => {
    let answer: () => Promise<TailnetStatus> = () => Promise.resolve(RUNNING);
    const { node: made } = node({ readTailnetSettings: () => answer() });
    await made.read();
    answer = () => Promise.reject(new Error("offline"));
    await made.read();
    expect(made.current().available).toBe(true);
    expect(made.current().setting?.state).toBe("running");
    expect(made.current().refusal).toBeUndefined();
  });

  test("never keeps the login link", async () => {
    const link = "https://login.example/a/secret-1";
    const { node: made, views } = node({ readTailnetSettings: () => Promise.resolve({ enabled: true, state: "needs login", loginUrl: link }) });
    await made.read();
    expect(JSON.stringify(views)).not.toContain("secret-1");
    expect(JSON.stringify(settingOf({ enabled: true, state: "needs login", loginUrl: link }))).not.toContain("secret-1");
  });
});

describe("a change", () => {
  test("waits for the server's answer: the switch shows the old setting and takes no second press until then", async () => {
    const sent = later<TailnetStatus>();
    const bodies: boolean[] = [];
    const { node: made } = node({
      readTailnetSettings: () => Promise.resolve(OFF),
      writeTailnetSettings: (body) => {
        bodies.push(body.enabled);
        return sent.promise;
      },
    });
    await made.read();
    const first = made.change(true);
    expect(made.current().busy).toBe(true);
    expect(made.current().setting?.enabled).toBe(false);
    // A second press while it is on its way sends nothing.
    await made.change(false);
    expect(bodies).toEqual([true]);
    sent.resolve({ enabled: true, state: "needs login" });
    await first;
    expect(made.current()).toMatchObject({ busy: false, setting: { enabled: true, state: "needs login" } });
  });

  test("a refused change leaves the setting and keeps the server's line as it came", async () => {
    const line = "Tailnet changes can only be made on the local network.";
    const { node: made } = node({
      readTailnetSettings: () => Promise.resolve(RUNNING),
      writeTailnetSettings: () => Promise.reject(new OperadApiError(403, line)),
    });
    await made.read();
    await made.change(false);
    expect(made.current()).toMatchObject({ busy: false, refusal: line, setting: { enabled: true } });
  });

  test("the line is shown whatever it says: it is not matched against any text", async () => {
    const { node: made } = node({
      readTailnetSettings: () => Promise.resolve(OFF),
      writeTailnetSettings: () => Promise.reject(new OperadApiError(500, "something else entirely")),
    });
    await made.read();
    await made.change(true);
    expect(made.current().refusal).toBe("something else entirely");
  });

  test("the next change clears the line of the one before", async () => {
    let refuse = true;
    const { node: made } = node({
      readTailnetSettings: () => Promise.resolve(OFF),
      writeTailnetSettings: () => (refuse ? Promise.reject(new OperadApiError(403, "no")) : Promise.resolve(RUNNING)),
    });
    await made.read();
    await made.change(true);
    expect(made.current().refusal).toBe("no");
    refuse = false;
    await made.change(true);
    expect(made.current().refusal).toBeUndefined();
  });

  test("nothing is sent before the setting is known", async () => {
    const { node: made } = node({});
    await made.change(true);
    await made.logOut();
    expect(made.current().busy).toBe(false);
  });

  test("a read that was on its way before the change does not replace the change's answer", async () => {
    const slow = later<TailnetStatus>();
    let reads = 0;
    const { node: made } = node({
      readTailnetSettings: () => {
        reads += 1;
        return reads === 1 ? Promise.resolve(OFF) : slow.promise;
      },
      writeTailnetSettings: () => Promise.resolve(RUNNING),
    });
    await made.read();
    const stale = made.read();
    await made.change(true);
    slow.resolve(OFF);
    await stale;
    expect(made.current().setting?.enabled).toBe(true);
  });

  test("Log out asks the server and shows what it answers", async () => {
    const { node: made } = node({
      readTailnetSettings: () => Promise.resolve(RUNNING),
      logOutTailnet: () => Promise.resolve(OFF),
    });
    await made.read();
    await made.logOut();
    expect(made.current().setting).toEqual({ enabled: false, state: "stopped" });
  });
});

describe("a read that fails", () => {
  const reconnect: Change = { events: [], reconnected: true };

  test("for a passing reason is made again when the stream reconnects, and the section is listed then", async () => {
    let fail = true;
    const hub = new ChangeHub();
    const { node: made } = node({ readTailnetSettings: () => (fail ? Promise.reject(new OperadApiError(503, "busy")) : Promise.resolve(RUNNING)) });
    const stop = made.retryOnReconnect((listener) => hub.subscribe(listener));
    await made.read();
    expect(made.current().available).toBe(false);
    fail = false;
    hub.emit(reconnect);
    await Promise.resolve();
    await Promise.resolve();
    expect(made.current().available).toBe(true);
    stop();
  });

  test("with no answer at all is made again too", async () => {
    let fail = true;
    const hub = new ChangeHub();
    const { node: made } = node({ readTailnetSettings: () => (fail ? Promise.reject(new Error("offline")) : Promise.resolve(RUNNING)) });
    made.retryOnReconnect((listener) => hub.subscribe(listener));
    await made.read();
    fail = false;
    hub.emit(reconnect);
    await Promise.resolve();
    await Promise.resolve();
    expect(made.current().available).toBe(true);
  });

  test("because the server does not know the route (404) is not asked again", async () => {
    const hub = new ChangeHub();
    let reads = 0;
    const { node: made } = node({
      readTailnetSettings: () => {
        reads += 1;
        return Promise.reject(new OperadApiError(404, "the server answered 404"));
      },
    });
    made.retryOnReconnect((listener) => hub.subscribe(listener));
    await made.read();
    hub.emit(reconnect);
    await Promise.resolve();
    expect(reads).toBe(1);
    expect(made.current().available).toBe(false);
  });

  test("is not asked again once the section is listed, and not after the retry is stopped", async () => {
    const hub = new ChangeHub();
    let reads = 0;
    const { node: made } = node({
      readTailnetSettings: () => {
        reads += 1;
        return Promise.reject(new Error("offline"));
      },
    });
    const stop = made.retryOnReconnect((listener) => hub.subscribe(listener));
    await made.read();
    stop();
    hub.emit(reconnect);
    await Promise.resolve();
    expect(reads).toBe(1);
  });
});

describe("a read that overlaps a change", () => {
  /** A node whose reads and change are answered by hand, in any order. */
  function held() {
    const reads: ReturnType<typeof later<TailnetStatus>>[] = [];
    const change = later<TailnetStatus>();
    const { node: made } = node({
      readTailnetSettings: () => {
        const next = later<TailnetStatus>();
        reads.push(next);
        return next.promise;
      },
      writeTailnetSettings: () => change.promise,
    });
    return { made, reads, change };
  }
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
  };

  test("one that began before the change is dropped when it answers after the change settled", async () => {
    const { made, reads, change } = held();
    const first = made.read();
    reads[0]?.resolve(OFF);
    await first;
    const stale = made.read();
    const asking = made.change(true);
    change.resolve(RUNNING);
    await asking;
    reads[1]?.resolve(OFF);
    await stale;
    expect(made.current().setting?.enabled).toBe(true);
  });

  test("one that began during the change is dropped when it answers after the change settled", async () => {
    const { made, reads, change } = held();
    const first = made.read();
    reads[0]?.resolve(OFF);
    await first;
    const asking = made.change(true);
    const during = made.read();
    change.resolve(RUNNING);
    await asking;
    reads[1]?.resolve(OFF);
    await during;
    expect(made.current().setting?.enabled).toBe(true);
  });

  test("one that began during the change is dropped when it answers before the change settled", async () => {
    const { made, reads, change } = held();
    const first = made.read();
    reads[0]?.resolve(OFF);
    await first;
    const asking = made.change(true);
    const during = made.read();
    reads[1]?.resolve(OFF);
    await during;
    await settle();
    change.resolve(RUNNING);
    await asking;
    expect(made.current().setting?.enabled).toBe(true);
  });

  test("one that began after the change settled is taken", async () => {
    const { made, reads, change } = held();
    const first = made.read();
    reads[0]?.resolve(OFF);
    await first;
    const asking = made.change(true);
    change.resolve(RUNNING);
    await asking;
    const after = made.read();
    reads[1]?.resolve({ enabled: true, state: "needs login" });
    await after;
    expect(made.current().setting?.state).toBe("needs login");
  });
});

describe("the login page", () => {
  test("opens the link the server gives now, when it is https, and keeps nothing", async () => {
    const opened: string[] = [];
    const { node: made, views } = node({ readTailnetSettings: () => Promise.resolve({ enabled: true, state: "needs login", loginUrl: "https://login.example/a/1" }) });
    expect(await made.logIn((url) => opened.push(url))).toBe(true);
    expect(opened).toEqual(["https://login.example/a/1"]);
    expect(JSON.stringify(made.current())).not.toContain("login.example");
    expect(views).toEqual([]);
  });

  test("opens nothing for a link that is not https, or none", async () => {
    const opened: string[] = [];
    const plain = node({ readTailnetSettings: () => Promise.resolve({ enabled: true, state: "needs login", loginUrl: "http://login.example/a/1" }) });
    expect(await plain.node.logIn((url) => opened.push(url))).toBe(false);
    const none = node({ readTailnetSettings: () => Promise.resolve({ enabled: true, state: "needs login" }) });
    expect(await none.node.logIn((url) => opened.push(url))).toBe(false);
    const failed = node({ readTailnetSettings: () => Promise.reject(new Error("offline")) });
    expect(await failed.node.logIn((url) => opened.push(url))).toBe(false);
    expect(opened).toEqual([]);
  });
});

describe("following the server", () => {
  const login: Change = { events: [{ type: "login" }], reconnected: false };

  function following() {
    const hub = new ChangeHub();
    const clock = new Clock();
    let answer: TailnetStatus = { enabled: true, state: "needs login" };
    let reads = 0;
    const { node: made } = node({
      readTailnetSettings: () => {
        reads += 1;
        return Promise.resolve(answer);
      },
    });
    const stop = made.follow((listener) => hub.subscribe(listener), clock);
    return { hub, clock, made, stop, reads: () => reads, answer: (next: TailnetStatus) => (answer = next) };
  }

  test("a login that finished is read when the stream says the link went away, and not before", async () => {
    const run = following();
    await run.made.read();
    expect(run.made.current().setting?.state).toBe("needs login");
    const before = run.reads();
    // Time passing alone asks nothing: there is no timer.
    run.clock.advance(60_000);
    expect(run.reads()).toBe(before);
    run.answer(RUNNING);
    run.hub.emit(login);
    await Promise.resolve();
    await Promise.resolve();
    expect(run.made.current().setting?.state).toBe("running");
    run.stop();
  });

  test("other events ask nothing; a reconnect reads once", async () => {
    const run = following();
    run.hub.emit({ events: [{ type: "bot", bot: "b1" }], reconnected: false });
    expect(run.reads()).toBe(0);
    run.hub.emit({ events: [], reconnected: true });
    expect(run.reads()).toBe(1);
    expect(touchesLogin(login)).toBe(true);
    run.stop();
  });

  test("a burst of events reads at a calm pace", async () => {
    const run = following();
    for (let count = 0; count < 5; count += 1) run.hub.emit(login);
    await Promise.resolve();
    await Promise.resolve();
    // One at once, the rest as one read after the gap.
    expect(run.reads()).toBe(1);
    run.clock.advance(250);
    await Promise.resolve();
    expect(run.reads()).toBe(2);
    run.stop();
  });

  test("after it is stopped the stream is let go, a read waiting for its gap does not run, and nothing waits", async () => {
    const run = following();
    run.hub.emit(login);
    run.hub.emit(login);
    expect(run.reads()).toBe(1);
    // The first read is done and the second waits for its gap.
    await Promise.resolve();
    await Promise.resolve();
    expect(run.clock.pending).toBe(1);
    run.stop();
    expect(run.clock.pending).toBe(0);
    run.clock.advance(1_000);
    await Promise.resolve();
    expect(run.reads()).toBe(1);
    run.hub.emit(login);
    expect(run.reads()).toBe(1);
  });

  test("the stream's subscription is given back when it is stopped", () => {
    let listeners = 0;
    const { node: made } = node({ readTailnetSettings: () => Promise.resolve(RUNNING) });
    const stop = made.follow(() => {
      listeners += 1;
      return () => {
        listeners -= 1;
      };
    }, new Clock());
    expect(listeners).toBe(1);
    stop();
    expect(listeners).toBe(0);
  });
});

describe("the rows under the switch", () => {
  test("off shows only the switch, whatever the state says", () => {
    expect(rowsOf({ enabled: false, state: "stopped" })).toEqual({ kind: "off" });
    expect(rowsOf({ enabled: false, state: "needs login" })).toEqual({ kind: "off" });
  });

  test("needs login, running and stopped while on", () => {
    expect(rowsOf({ enabled: true, state: "needs login" })).toEqual({ kind: "login" });
    expect(rowsOf(settingOf(RUNNING))).toEqual({
      kind: "running",
      name: { value: "operad-studio", shown: "operad-studio" },
      address: { value: "100.101.14.7", shown: "100.101.14.7" },
    });
    expect(rowsOf({ enabled: true, state: "stopped", note: "The settings file is not valid." })).toEqual({ kind: "stopped", note: "The settings file is not valid." });
    expect(rowsOf({ enabled: true, state: "stopped" })).toEqual({ kind: "stopped", note: undefined });
  });

  test("a name or address with control characters is shown cleaned", () => {
    expect(rowsOf({ enabled: true, state: "running", hostname: "a\nb", address: "" })).toEqual({ kind: "running", name: { value: "a\nb", shown: "a b" }, address: undefined });
  });

  test("a long host name is drawn shortened and copied whole", () => {
    const long = `${"host".repeat(30)}.tailnet.example`;
    const rows = rowsOf({ enabled: true, state: "running", hostname: long });
    if (rows.kind !== "running") throw new Error("not running");
    expect(rows.name?.value).toBe(long);
    expect([...(rows.name?.shown ?? "")]).toHaveLength(40);
    expect(rows.name?.shown.endsWith("…")).toBe(true);
  });
});

describe("the caption's computer", () => {
  test("is this computer when the server runs here, else the address the app shows", () => {
    expect(computerOf({ state: "running", kind: "local", url: "http://127.0.0.1:8766" })).toBe("This computer");
    expect(computerOf({ state: "running", kind: "remote", url: "http://10.0.0.5:8766" })).toBe("http://10.0.0.5:8766");
    expect(computerOf(undefined)).toBe("This computer");
    setWordsLanguage("zh-Hans");
    try {
      expect(computerOf({ state: "running", kind: "local", url: "http://127.0.0.1:8766" })).toBe("这台电脑");
    } finally {
      setWordsLanguage("en");
    }
  });
});
