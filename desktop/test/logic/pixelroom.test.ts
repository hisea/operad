// The pixel room of a project (desktop/design/pixel/README.md): what stands where for a project's tasks, as a table of
// cases, the switch as desktop.json holds it, its words and the files the app ships.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { LinkProgress, TaskSummary } from "../../src/api/operad-api";
import { NO_SEATS, pixelRoom, ROOM_SLOTS, type PixelRoom, type RoomSeats } from "../../src/logic/pixelroom";
import { pixelRoomsOf, withPixelRooms } from "../../src/logic/settings";
import { WORD_TABLES } from "../../src/logic/words";

const DESKTOP = resolve(import.meta.dir, "../..");

const task = (id: string, extra: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  title: `task ${id}`,
  owner: { type: "project", id: "p1" },
  state: "queued",
  queue: "default",
  chat: id,
  createdAt: Number(id.replace(/\D/g, "")) || 1,
  updatedAt: 1,
  ...extra,
});
const writing = (id: string, agent = "claude", extra: Partial<TaskSummary> = {}): TaskSummary => task(id, { state: "working", step: "work", agent, ...extra });
const link = (state: LinkProgress["state"], doer = "agent", kind = "code"): LinkProgress => ({ kind, doer, state, runs: 1, failures: 0, sentBack: 0 });
const line = (code: string) => ({ code, text: code });

const room = (tasks: readonly TaskSummary[], before?: RoomSeats, asking: readonly string[] = [], templates?: ReadonlySet<string>): PixelRoom =>
  pixelRoom(tasks, { asking: (one) => asking.includes(one.id), templates }, before);
/** Each thing as `slot picture x,y`, then the task a press opens. */
const drawn = (now: PixelRoom): string[] =>
  now.things.map((thing) => `${thing.slot} ${thing.picture} ${thing.left},${thing.top}${thing.task === undefined ? "" : ` > ${thing.task.id}`}`);

describe("what is in the room", () => {
  test("a project with no task is empty and has no line of numbers", () => {
    expect(room([])).toEqual({ things: [], seats: { desks: [undefined, undefined, undefined, undefined], reviewer: undefined, machine: undefined }, counts: undefined });
  });

  test("done and closed tasks leave the room empty, with numbers of nothing", () => {
    const now = room([task("t1", { state: "done" }), task("t2", { state: "closed" })]);
    expect(now.things).toEqual([]);
    expect(now.counts).toEqual({ queued: 0, working: 0, pending: 0 });
  });

  test("one of each: a person, the machine desk, a pile, a folder on the counter with the bell and one on the floor", () => {
    const now = room([
      task("t1"),
      writing("t2"),
      task("t3", { state: "working", step: "check" }),
      task("t4", { state: "pending" }),
      task("t5", { state: "pending", reasonLine: line("step-failed") }),
    ]);
    // In the order they are drawn: what stands lower is over what stands higher.
    expect(drawn(now)).toEqual([
      "bell bell-rings 258,61",
      "folder-0 folder-waits 238,74",
      "pile-0 pile-1 26,98",
      "machine desk-machine 118,63 > t3",
      "desk-0 agent-claude 60,71 > t2",
      "failed folder-failed 245,111",
    ]);
    expect(now.counts).toEqual({ queued: 1, working: 2, pending: 2 });
    expect(now.things.filter((thing) => thing.person === true).map((thing) => thing.task?.id)).toEqual(["t2"]);
    expect(now.things.map((thing) => thing.moves)).toEqual([undefined, undefined, undefined, "machine", "person", undefined]);
  });

  test("each agent has its strip, every other one agent-other; four write at the four places", () => {
    expect(drawn(room([writing("t1", "claude"), writing("t2", "codex"), writing("t3", "pi"), writing("t4", "grok")]))).toEqual([
      "desk-0 agent-claude 60,71 > t1",
      "desk-1 agent-codex 96,89 > t2",
      "desk-2 agent-pi 60,105 > t3",
      "desk-3 agent-other 134,107 > t4",
    ]);
  });

  test("five agents: four sit, the fifth is only in the line's number", () => {
    const now = room([1, 2, 3, 4, 5].map((n) => writing(`t${n}`)));
    expect(now.things.map((thing) => thing.task?.id)).toEqual(["t1", "t2", "t3", "t4"]);
    expect(now.counts?.working).toBe(5);
  });

  test("a review running: the reviewer at the whiteboard and no writer for the reviewed task", () => {
    const reviewed = task("t1", { state: "working", step: "review" });
    const review = writing("t2", "codex", { reviewOf: "t1" });
    const now = room([reviewed, review]);
    expect(drawn(now)).toEqual(["reviewer agent-codex 174,73 > t1"]);
    expect(now.counts?.working).toBe(1);
    // Also when the reviewed task still says it works: its review runs, so nobody writes for it.
    expect(drawn(room([writing("t1"), review]))).toEqual(["reviewer agent-codex 174,73 > t1"]);
    // A review that waits in its queue seats nobody.
    expect(room([reviewed, task("t2", { reviewOf: "t1" })]).things).toEqual([]);
  });

  test("the reviewer sits besides four writers, and one whiteboard holds one", () => {
    const now = room([
      writing("t1"), writing("t2"), writing("t3"), writing("t4"),
      task("t5", { state: "working", step: "review" }), writing("t6", "pi", { reviewOf: "t5" }),
      task("t7", { state: "working", step: "review" }), writing("t8", "pi", { reviewOf: "t7" }),
    ]);
    expect(now.things.map((thing) => thing.slot)).toEqual(["desk-0", "reviewer", "desk-1", "desk-2", "desk-3"]);
    expect(now.things.find((thing) => thing.slot === "reviewer")?.task?.id).toBe("t5");
  });

  test("checks, a merge and a prepare step are the machine desk with nobody; one desk, for the oldest and then for the one that had it", () => {
    for (const step of ["prepare", "check", "merge"] as const) {
      expect(drawn(room([task("t1", { state: "working", step, agent: "claude" })]))).toEqual(["machine desk-machine 118,63 > t1"]);
    }
    const first = room([task("t2", { state: "working", step: "check" })]);
    const both = room([task("t1", { state: "working", step: "merge" }), task("t2", { state: "working", step: "check" })], first.seats);
    expect(drawn(both)).toEqual(["machine desk-machine 118,63 > t2"]);
  });

  test("nothing runs for a task that waits for a place or for a worker node", () => {
    const full = { reason: 'queue "default" is full', reasonLine: line("queue-full") };
    expect(room([writing("t1", "claude", full), task("t2", { state: "working", step: "check", ...full })]).things).toEqual([]);
    expect(room([writing("t1", "claude", { stepWaits: true })]).things).toEqual([]);
    // A check or a merge that waits for a worker node or a place leaves the machine desk empty.
    for (const step of ["check", "merge"] as const) {
      expect(room([task("t1", { state: "working", step, stepWaits: true })]).things).toEqual([]);
    }
  });

  test("an agent asking stays at its desk, and its folder is on the counter with the bell", () => {
    expect(drawn(room([writing("t1")], NO_SEATS, ["t1"]))).toEqual(["bell bell-rings 258,61", "folder-0 folder-waits 238,74", "desk-0 agent-claude 60,71 > t1"]);
  });

  test("two that wait are two folders and one bell", () => {
    expect(drawn(room([task("t1", { state: "pending" }), task("t2", { state: "pending" }), task("t3", { state: "pending" })]))).toEqual([
      "bell bell-rings 258,61",
      "folder-0 folder-waits 232,74",
      "folder-1 folder-waits 244,77",
    ]);
  });

  test.each([
    ["a chain at a failed link", { progress: [link("passed"), link("failed", "exec", "check")] }],
    ["failed checks", { reasonLine: line("check-failed") }],
    ["a failed prepare step", { reasonLine: line("prepare-failed"), progress: [link("waiting")] }],
    ["an agent that stopped", { reasonLine: line("agent-stopped") }],
  ] satisfies [string, Partial<TaskSummary>][])("a failed step (%s) is the folder on the floor and not the one on the counter", (_name, extra) => {
    expect(drawn(room([task("t1", { state: "pending", ...extra })], NO_SEATS, ["t1"]))).toEqual(["failed folder-failed 245,111"]);
  });

  test.each([
    ["for acceptance", { reasonLine: line("waiting-for-acceptance") }],
    ["for a person link", { progress: [link("waiting", "person", "approve")] }],
  ] satisfies [string, Partial<TaskSummary>][])("a pending task that waits %s is on the counter", (_name, extra) => {
    expect(drawn(room([task("t1", { state: "pending", ...extra })]))).toEqual(["bell bell-rings 258,61", "folder-0 folder-waits 238,74"]);
  });

  test.each([
    [1, ["pile-0 pile-1"]],
    [2, ["pile-0 pile-1"]],
    [3, ["pile-0 pile-2"]],
    [6, ["pile-0 pile-2"]],
    [7, ["pile-0 pile-3"]],
    [12, ["pile-0 pile-3"]],
    [13, ["pile-0 pile-3", "pile-1 pile-3", "pile-2 pile-2"]],
  ] as const)("%i queued tasks are these piles", (count, piles) => {
    const now = room(Array.from({ length: count }, (_, n) => task(`t${n}`)));
    expect(now.things.map((thing) => `${thing.slot} ${thing.picture}`)).toEqual([...piles]);
    expect(now.counts?.queued).toBe(count);
  });

  test("a scheduled task itself is in no list and in no room", () => {
    const now = room([task("t1"), task("t2")], NO_SEATS, [], new Set(["t2"]));
    expect(now.counts).toEqual({ queued: 1, working: 0, pending: 0 });
  });

  test("a chain's link that is a task of its own is the chain's person, once, and opens the chain", () => {
    const chain = task("261224-abcd", { state: "working", step: "work", agent: "claude", progress: [link("running", "agent", "image")] });
    const child = writing("261224-abcd-2", "codex");
    expect(drawn(room([chain, child]))).toEqual(["desk-0 agent-codex 60,71 > 261224-abcd"]);
    // While the link waits in its queue, the chain's own agent does not run either.
    expect(room([chain, task("261224-abcd-2")]).things).toEqual([]);
    expect(room([chain, task("261224-abcd-2", { state: "done" })]).things.map((thing) => thing.picture)).toEqual(["agent-claude"]);
  });

  test("a task keeps its desk while its agent runs: others that start or end do not move it", () => {
    const first = room([writing("t1"), writing("t2", "codex"), writing("t3", "pi")]);
    // t1 ends; an older task and a newer one start.
    const next = room([writing("t2", "codex"), writing("t3", "pi"), writing("t0", "grok"), writing("t9")], first.seats);
    expect(next.seats.desks).toEqual(["t0", "t2", "t3", "t9"]);
    const later = room([writing("t3", "pi"), writing("t9")], next.seats);
    expect(later.seats.desks).toEqual([undefined, undefined, "t3", "t9"]);
    // A fifth, older than all, takes nobody's desk.
    const full = room([writing("t3"), writing("t4"), writing("t5"), writing("t6"), writing("t1")], room([writing("t3"), writing("t4"), writing("t5"), writing("t6")]).seats);
    expect(full.seats.desks).toEqual(["t3", "t4", "t5", "t6"]);
  });

  test("the slots are drawn from the higher floor to the lower one", () => {
    // Every slot filled at once: each thing's lower edge is at or below the one drawn before it.
    const many = [
      ...Array.from({ length: 13 }, (_, n) => task(`q${n}`)),
      ...[1, 2, 3, 4].map((n) => writing(`t${n}`)),
      task("t5", { state: "working", step: "review" }), writing("t6", "pi", { reviewOf: "t5" }),
      task("t7", { state: "working", step: "check" }),
      task("t8", { state: "pending" }), task("t9", { state: "pending" }), task("t10", { state: "pending", reasonLine: line("step-failed") }),
    ];
    const things = room(many).things;
    expect(things.map((thing) => thing.slot)).toEqual([...ROOM_SLOTS]);
    const edges = things.map((thing) => thing.top + thing.height - (thing.moves === undefined ? 0 : 1));
    expect(edges).toEqual([...edges].sort((a, b) => a - b));
  });
});

describe("the Pixel rooms setting", () => {
  test.each([
    ["no file", undefined, false],
    ["no key", "{}", false],
    ["a word", '{"pixelRooms":"true"}', false],
    ["true", '{"pixelRooms":true}', true],
  ] as const)("%s reads as %p", (_name, text, on) => {
    expect(pixelRoomsOf(text)).toBe(on);
  });

  test("writing it keeps every other key", () => {
    expect(JSON.parse(withPixelRooms('{"scale":110}', true))).toEqual({ scale: 110, pixelRooms: true });
  });

  test("its words are those approved, and are in ADR 0002 D2", () => {
    expect(WORD_TABLES.en.pixelRooms).toBe("Pixel rooms");
    expect(WORD_TABLES["zh-Hans"].pixelRooms).toBe("像素房间");
    expect(readFileSync(join(DESKTOP, "..", "docs", "adr", "0002-core-boundary.md"), "utf8")).toContain("| Pixel rooms | 像素房间 |");
  });
});

test("the pictures the app ships are the design's, byte for byte", () => {
  for (const name of ["room", "agent-claude", "agent-codex", "agent-pi", "agent-other", "desk-machine", "pile-1", "pile-2", "pile-3", "folder-waits", "folder-failed", "bell-rings"]) {
    expect(readFileSync(join(DESKTOP, "app", "room", `${name}.png`)).equals(readFileSync(join(DESKTOP, "design", "pixel", `${name}.png`)))).toBe(true);
  }
});
