// The page Projects, the rooms of all projects: whose tasks are in which room and in what order, the size of a room and
// the number of columns for a width, and which rooms are in view.
import { describe, expect, test } from "bun:test";
import type { TaskSummary } from "../../src/api/operad-api";
import { inView, roomColumns, roomScale, roomsOf } from "../../src/logic/rooms";

const task = (id: string, type: "project" | "bot", owner: string): TaskSummary => ({
  id,
  owner: { type, id: owner },
  state: "queued",
  queue: "default",
  chat: id,
  createdAt: 1,
  updatedAt: 1,
});

describe("the rooms of all projects", () => {
  test("they stand in the sidebar's order of the projects, each with its own tasks; a bot's are in none", () => {
    const rooms = roomsOf(
      [{ id: "zeta" }, { id: "alpha" }, { id: "empty" }],
      [task("t1", "project", "alpha"), task("t2", "bot", "zeta"), task("t3", "project", "zeta"), task("t4", "project", "alpha"), task("t5", "project", "gone")],
    );
    expect([...rooms].map(([project, tasks]) => [project, tasks.map((one) => one.id)])).toEqual([
      ["zeta", ["t3"]],
      ["alpha", ["t1", "t4"]],
      ["empty", []],
    ]);
  });

  test.each([
    [0, 1, 1],
    [320, 1, 1],
    [639, 1, 1],
    [640, 2, 1],
    [1319, 2, 1],
    [1320, 2, 2],
    [1999, 2, 2],
    [2000, 2, 3],
  ])("a page %d points wide draws rooms at %d times in %d columns", (width, scale, columns) => {
    expect([roomScale(width), roomColumns(width)]).toEqual([scale as 1 | 2, columns]);
  });

  test.each([
    [0, true],
    [799, true],
    [800, false],
    [-400, false],
    [-399, true],
  ])("a room 400 high that begins at %d is in a view 800 high: %p", (top, seen) => {
    expect(inView(top, 400, 0, 800)).toBe(seen);
  });

  test("a scrolled page looks at what it shows now", () => {
    expect([inView(0, 400, 400, 800), inView(1100, 400, 400, 800), inView(1200, 400, 400, 800)]).toEqual([false, true, false]);
  });
});
