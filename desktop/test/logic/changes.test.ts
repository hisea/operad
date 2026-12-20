import { describe, expect, test } from "bun:test";
import type { ChangeEvent, OperadClient } from "../../src/api/operad-api";
import { Answers, ChangeHub, CoalescedRead, keepSame, READ_GAP_MS, touchesInbox, touchesTasks, type Change, type ReadClock } from "../../src/logic/changes";
import { INBOX_READ_MS, MenuBar, type MenuClock } from "../../src/logic/tray";
import { fakeClient, fakeStream, task } from "../fake";

/** A clock whose timers fire only when the test moves it on. */
function manualClock(): ReadClock & MenuClock & { advance(ms: number): void; pending(): number } {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; tick: () => void }>();
  return {
    now: () => now,
    setTimeout: (tick, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, tick });
      return id;
    },
    clearTimeout: (handle) => {
      if (typeof handle === "number") timers.delete(handle);
    },
    advance(ms) {
      now += ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= now).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) return;
        timers.delete(due[0]);
        due[1].tick();
      }
    },
    pending: () => timers.size,
  };
}

/** A read the test finishes by hand. */
function slowReads() {
  const waiting: (() => void)[] = [];
  let started = 0;
  return {
    read: (): Promise<void> => {
      started += 1;
      return new Promise((done) => waiting.push(done));
    },
    started: () => started,
    finish: async (): Promise<void> => {
      waiting.shift()?.();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

/** Lets what is already resolved run: the promises of a stream read and its callbacks. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}

const taskChange = (id: string, owner = { type: "project" as const, id: "web" }): ChangeEvent => ({ type: "task", task: id, owner });
const change = (...events: ChangeEvent[]): Change => ({ events, reconnected: false });

describe("what a change touches", () => {
  test("a task list is touched by a task, of its owner when it is one owner's", () => {
    expect(touchesTasks(change(taskChange("t1")))).toBe(true);
    expect(touchesTasks(change(taskChange("t1")), { project: "web" })).toBe(true);
    expect(touchesTasks(change(taskChange("t1")), { project: "other" })).toBe(false);
    expect(touchesTasks(change(taskChange("t1")), { bot: "web" })).toBe(false);
    expect(touchesTasks(change(taskChange("t1", { type: "bot" as never, id: "mail" })), { bot: "mail" })).toBe(true);
    expect(touchesTasks(change({ type: "question", chat: "c" }))).toBe(false);
    expect(touchesTasks({ events: [], reconnected: true }, { project: "other" })).toBe(true);
  });

  test("the inbox is touched by any event, and by a reconnect", () => {
    for (const event of [taskChange("t1"), { type: "question", chat: "c" }, { type: "bot", bot: "b" }, { type: "login" }] satisfies ChangeEvent[]) {
      expect(touchesInbox(change(event))).toBe(true);
    }
    expect(touchesInbox({ events: [], reconnected: true })).toBe(true);
    expect(touchesInbox(change())).toBe(false);
  });
});

describe("events that come together make few reads", () => {
  test("one read under way and one after it, whatever came meanwhile, started after the gap", async () => {
    const clock = manualClock();
    const reads = slowReads();
    const coalesced = new CoalescedRead(reads.read, clock);
    for (let event = 0; event < 50; event += 1) coalesced.request();
    expect(reads.started()).toBe(1);
    await reads.finish();
    // The one after it waits for the gap on the injected clock.
    expect(reads.started()).toBe(1);
    expect(clock.pending()).toBe(1);
    for (let event = 0; event < 50; event += 1) coalesced.request();
    clock.advance(READ_GAP_MS);
    expect(reads.started()).toBe(2);
    await reads.finish();
    // Nothing asked for meanwhile: nothing more, once the gap has passed.
    clock.advance(READ_GAP_MS);
    expect(clock.pending()).toBe(0);
    expect(reads.started()).toBe(2);
  });

  test("events a few milliseconds apart make a read each gap, not one each; the first after a quiet time reads at once", async () => {
    const clock = manualClock();
    let started = 0;
    const coalesced = new CoalescedRead(() => {
      started += 1;
      return Promise.resolve();
    }, clock);
    coalesced.request();
    expect(started).toBe(1);
    await settle();
    for (let event = 0; event < 20; event += 1) {
      clock.advance(5);
      coalesced.request();
    }
    expect(started).toBe(1);
    clock.advance(READ_GAP_MS);
    expect(started).toBe(2);
    await settle();
    clock.advance(READ_GAP_MS);
    expect(started).toBe(2);
    coalesced.request();
    expect(started).toBe(3);
  });

  test("a failed read does not stop the next", async () => {
    const clock = manualClock();
    let started = 0;
    const coalesced = new CoalescedRead(() => {
      started += 1;
      return started === 1 ? Promise.reject(new Error("down")) : Promise.resolve();
    }, clock);
    coalesced.request();
    await settle();
    coalesced.request();
    clock.advance(READ_GAP_MS);
    expect(started).toBe(2);
  });

  test("nothing is read after it is disposed", async () => {
    const clock = manualClock();
    const reads = slowReads();
    const coalesced = new CoalescedRead(reads.read, clock);
    coalesced.request();
    coalesced.request();
    coalesced.dispose();
    await reads.finish();
    clock.advance(READ_GAP_MS * 2);
    coalesced.request();
    expect(reads.started()).toBe(1);
    expect(clock.pending()).toBe(0);
  });
});

describe("an older answer after a newer one", () => {
  test("is dropped, and one in order is shown", () => {
    const answers = new Answers();
    const first = answers.ticket();
    const second = answers.ticket();
    expect(answers.accept(second)).toBe(true);
    expect(answers.accept(first)).toBe(false);
    const third = answers.ticket();
    expect(answers.accept(third)).toBe(true);
  });
});

describe("rows that did not change", () => {
  test("stay the same object, and a list with no change is the list it was", () => {
    const a = task({ id: "a" });
    const b = task({ id: "b" });
    const same = keepSame([a, b], [{ ...a }, { ...b }], (item) => item.id);
    expect(same[0]).toBe(a);
    expect(same[1]).toBe(b);
    const before = [a, b];
    expect(keepSame(before, [{ ...a }, { ...b }], (item) => item.id)).toBe(before);
    const next = keepSame(before, [{ ...a }, { ...b, title: "changed" }], (item) => item.id);
    expect(next[0]).toBe(a);
    expect(next[1]).not.toBe(b);
    expect(next[1]?.title).toBe("changed");
  });

  test("a row that moves, appears or goes is not mistaken for another", () => {
    const a = task({ id: "a" });
    const b = task({ id: "b" });
    const c = task({ id: "c" });
    const moved = keepSame([a, b], [b, a, c], (item) => item.id);
    expect(moved.map((item) => item.id)).toEqual(["b", "a", "c"]);
    expect(moved[0]).toBe(b);
    expect(moved[2]).toBe(c);
    expect(keepSame([a, b], [b], (item) => item.id)).toEqual([b]);
  });
});

describe("following the change stream", () => {
  const noWait = (): Promise<void> => Promise.resolve();

  test("each event goes to the lists, and the stream is opened from the last id after it ends", async () => {
    const first = fakeStream<ChangeEvent>();
    const second = fakeStream<ChangeEvent>();
    const opened: (string | undefined)[] = [];
    const streams = [first, second];
    const client = fakeClient({
      changeEvents: (last?: string) => {
        opened.push(last);
        return Promise.resolve(streams.shift()?.response ?? new Response(null, { status: 404 }));
      },
    });
    const hub = new ChangeHub();
    const heard: Change[] = [];
    const live: boolean[] = [];
    hub.onLive = (now) => live.push(now);
    hub.subscribe((one) => heard.push(one));
    const stop = hub.follow(client.client as OperadClient, noWait);
    await client.next("changeEvents");
    first.push(taskChange("t1"), "4");
    first.push({ type: "login" }, "5");
    first.end();
    // The stream ended: it comes back from the last id, and everything reads once.
    await client.next("changeEvents");
    await settle();
    expect(opened).toEqual([undefined, "5"]);
    expect(heard).toEqual([
      { events: [], reconnected: true },
      { events: [taskChange("t1")], reconnected: false },
      { events: [{ type: "login" }], reconnected: false },
      { events: [], reconnected: true },
    ]);
    expect(live).toEqual([true, false, true]);
    stop();
    second.end();
  });

  test("the first time the stream is live everything shown reads once, for what changed before it was live", async () => {
    const stream = fakeStream<ChangeEvent>();
    const client = fakeClient({ changeEvents: () => Promise.resolve(stream.response) });
    const hub = new ChangeHub();
    const heard: Change[] = [];
    hub.subscribe((one) => heard.push(one));
    const stop = hub.follow(client.client as OperadClient, noWait);
    await client.next("changeEvents");
    await settle();
    expect(heard).toEqual([{ events: [], reconnected: true }]);
    stop();
    stream.end();
  });

  test("a list that stops listening hears nothing more", () => {
    const hub = new ChangeHub();
    const heard: Change[] = [];
    const stop = hub.subscribe((one) => heard.push(one));
    hub.emit(change(taskChange("t1")));
    stop();
    hub.emit(change(taskChange("t2")));
    expect(heard.length).toBe(1);
  });
});

describe("the menu bar and the change stream", () => {
  function bar(clock: ReturnType<typeof manualClock>) {
    const reads = { inbox: 0, working: 0 };
    const menu = new MenuBar({
      port: { setTitle: () => undefined, setMenu: () => undefined },
      readInbox: () => {
        reads.inbox += 1;
        return Promise.resolve({ items: [] });
      },
      readWorking: () => {
        reads.working += 1;
        return Promise.resolve({ tasks: [] });
      },
      readUsage: () => Promise.resolve({ usage: [] }),
      open: () => undefined,
      openLink: () => undefined,
      quit: () => undefined,
      clock,
      log: () => undefined,
    });
    return { menu, reads };
  }

  test("while the stream is live the 30 second read is not made; while it is away it is", async () => {
    const clock = manualClock();
    const { menu, reads } = bar(clock);
    menu.start();
    await menu.refresh();
    expect(reads).toEqual({ inbox: 2, working: 2 });
    menu.setLive(true);
    clock.advance(INBOX_READ_MS * 3);
    expect(reads).toEqual({ inbox: 2, working: 2 });
    menu.setLive(false);
    clock.advance(INBOX_READ_MS);
    expect(reads.inbox).toBe(3);
    expect(reads.working).toBe(3);
    menu.dispose();
  });

  test("a working read that fails keeps the rows shown", async () => {
    const clock = manualClock();
    let fail = false;
    const shown: string[][] = [];
    const menu = new MenuBar({
      port: { setTitle: () => undefined, setMenu: (entries) => shown.push(entries.map((entry) => (entry.type === "normal" ? entry.label : "—"))) },
      readInbox: () => Promise.resolve({ items: [] }),
      readWorking: () => (fail ? Promise.reject(new Error("down")) : Promise.resolve({ tasks: [task({ id: "w1", title: "Busy one", state: "working", step: "review", reason: undefined })] })),
      readUsage: () => Promise.resolve({ usage: [] }),
      open: () => undefined,
      openLink: () => undefined,
      quit: () => undefined,
      clock,
      log: () => undefined,
    });
    await menu.refresh();
    const before = shown.at(-1);
    expect(before?.some((label) => label.includes("Busy one"))).toBe(true);
    fail = true;
    await menu.refresh();
    expect(shown.at(-1)).toEqual(before);
  });

  test("a change reads the working tasks, however many came, and the app hands the inbox in", async () => {
    const clock = manualClock();
    const { menu, reads } = bar(clock);
    menu.start();
    menu.setLive(true);
    await menu.refresh();
    const before = { ...reads };
    for (let event = 0; event < 20; event += 1) menu.changed();
    await Promise.resolve();
    await Promise.resolve();
    clock.advance(READ_GAP_MS);
    await Promise.resolve();
    await Promise.resolve();
    expect(reads.working - before.working).toBeLessThanOrEqual(2);
    expect(reads.working - before.working).toBeGreaterThanOrEqual(1);
    expect(reads.inbox).toBe(before.inbox);
    menu.dispose();
  });
});
