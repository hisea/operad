// The pages with pixel rooms: whose tasks are in which room and in what order, the size of a room on either page and
// where the one room stands, the number of columns for a width, and which rooms are in view.
import { describe, expect, test } from "bun:test";
import type { TaskSummary } from "../../src/api/operad-api";
import { inView, roomColumns, roomPlace, roomsOf, roomsStep, roomStep } from "../../src/logic/rooms";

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

  // Each step's edge in width and in height, on a screen with 2 pixels per point and on one with 1.
  test.each([
    // width, height, pixels per point, times
    [100, 100, 2, 1],
    [479, 900, 2, 1],
    [480, 900, 2, 1.5],
    [900, 269, 2, 1],
    [900, 270, 2, 1.5],
    [639, 900, 2, 1.5],
    [640, 900, 2, 2],
    [900, 359, 2, 1.5],
    [900, 360, 2, 2],
    [799, 900, 2, 2],
    [800, 900, 2, 2.5],
    [900, 449, 2, 2],
    [900, 450, 2, 2.5],
    [959, 900, 2, 2.5],
    [960, 900, 2, 3],
    [1200, 539, 2, 2.5],
    [1200, 540, 2, 3],
    [100, 100, 1, 1],
    [639, 900, 1, 1],
    [640, 900, 1, 2],
    [900, 359, 1, 1],
    [900, 360, 1, 2],
    [959, 900, 1, 2],
    [960, 900, 1, 3],
    [1200, 539, 1, 2],
    [1200, 540, 1, 3],
    // Half steps only where a point is an even number of pixels.
    [900, 900, 3, 2],
    [900, 900, 1.5, 2],
    [900, 900, 4, 2.5],
  ])("a space %d by %d with %d pixels per point draws one room at %d times", (width, height, ratio, times) => {
    expect(roomStep(width, height, ratio)).toBe(times);
  });

  test.each([
    // width, pixels per point, projects, times, columns
    [320, 2, 2, 1, 1],
    [479, 2, 2, 1, 1],
    [480, 2, 2, 1.5, 1],
    [639, 2, 2, 1.5, 1],
    // One project: 2 times always fills more.
    [640, 2, 1, 2, 1],
    [1200, 2, 1, 2, 1],
    // Two projects: two columns at 1.5 are 1000 wide, against one of 640.
    [999, 2, 2, 2, 1],
    [1000, 2, 2, 1.5, 2],
    [1200, 2, 2, 1.5, 2],
    [1319, 2, 2, 1.5, 2],
    [1320, 2, 2, 2, 2],
    // Ten: the third column at 1.5 comes at 1520.
    [1200, 2, 10, 1.5, 2],
    [1320, 2, 10, 2, 2],
    [1519, 2, 10, 2, 2],
    [1520, 2, 10, 1.5, 3],
    // Whole steps only: 2 times where it fits, else 1.
    [639, 1, 2, 1, 1],
    [640, 1, 2, 2, 1],
    [1200, 1, 10, 2, 1],
    [1320, 1, 10, 2, 2],
    [3000, 1, 10, 2, 4],
  ])("the page Projects %d wide with %d pixels per point and %d projects draws at %d times in %d columns", (width, ratio, projects, times, columns) => {
    expect([roomsStep(width, ratio, projects), roomColumns(width, roomsStep(width, ratio, projects))]).toEqual([times, columns]);
  });

  test.each([
    // The space, the line, the pixels per point; the room's size, its place and the space's height.
    [900, 700, 28, 2, { times: 2.5, left: 50, top: 111, height: 700 }],
    // The line takes its part of the height: 2.5 times would fit the space alone, not the room with its line.
    [900, 470, 28, 2, { times: 2, left: 130, top: 41, height: 470 }],
    [901, 701, 28, 2, { times: 2.5, left: 50.5, top: 111.5, height: 701 }],
    [901, 701, 28, 1, { times: 2, left: 130, top: 156, height: 701 }],
    // Not even 1 time fits: the space is as high as the room and its line, and the page scrolls.
    [700, 150, 28, 2, { times: 1, left: 190, top: 0, height: 208 }],
    [700, -20, 28, 2, { times: 1, left: 190, top: 0, height: 208 }],
  ])("a room in %d by %d with a line of %d and %d pixels per point", (width, height, under, ratio, place) => {
    expect(roomPlace(width, height, under, ratio)).toEqual(place);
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
