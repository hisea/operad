// `nsh test`: the rules of motion (../src/logic/motion.ts) on the Tasks page (motion-check.tsx), each row of the table with reduced
// motion on and off. The movements run natively, so a headless run shows where things end up, not the way there; what the page
// started is read from `started` (app/motion.ts) through `ctl:moves`, as `builds` counts what is drawn. The numbers and the curves
// are the logic's own tests (test/logic/motion.test.ts). The app's clock is manual: no test waits in real time.
import { expect, open, test } from "nsh/test";
import { framed, indicatorOf } from "../test/indicator";
import { COPIED_MS } from "../src/logic/taskid";

async function opened(reducedMotion: boolean) {
  const app = await open("./motion-check.tsx", { platform: "macos", width: 1200, height: 800, clock: {}, reducedMotion });
  await app.waitFor("id:task:t1");
  const moves = async (): Promise<string[]> => {
    await app.press("id:ctl:moves");
    const line = app.texts().find((text) => text.startsWith("moves")) ?? "moves";
    return line.split(" ").slice(1).filter((name) => name !== "");
  };
  const counts = async (): Promise<{ rows: number; list: number }> => {
    await app.press("id:ctl:count");
    const line = app.texts().find((text) => text.startsWith("rows ")) ?? "";
    return { rows: Number(/rows (\d+)/.exec(line)?.[1] ?? -1), list: Number(/list (\d+)/.exec(line)?.[1] ?? -1) };
  };
  return { app, moves, counts };
}

for (const reducedMotion of [false, true]) {
  const mode = `reduced motion ${reducedMotion ? "on" : "off"}`;

  test(`the chosen pill (${mode}): nsh's indicator follows each press, a second press goes on from there, nothing waits for it, and only one lift is drawn after a change of tab`, async () => {
    const { app, moves } = await opened(reducedMotion);
    const track = "tasks-filter";
    await app.waitUntil(() => indicatorOf(app, track)?.x === app.layout("id:filter:active")?.x);
    const lifted = (id: string): boolean => app.viewStyle(`id:filter:${id}`)?.backgroundColor !== undefined || app.viewStyle(`id:filter:${id}`)?.boxShadow !== undefined;
    for (const id of ["active", "done", "closed"]) expect(lifted(id)).toBe(false);
    await app.press("id:filter:done");
    // Nothing waits for the movement: the filter is chosen, its rows are shown, and the indicator is on the pressed pill; no tab draws a lift of its own.
    expect(app.accessibility("id:filter:done")?.selected).toBe(true);
    expect(indicatorOf(app, track)).toEqual(framed(app.layout("id:filter:done")));
    for (const id of ["active", "done", "closed"]) expect(lifted(id)).toBe(false);
    await app.press("id:filter:closed");
    expect(app.accessibility("id:filter:closed")?.selected).toBe(true);
    expect(indicatorOf(app, track)).toEqual(framed(app.layout("id:filter:closed")));
    for (const id of ["active", "done", "closed"]) expect(lifted(id)).toBe(false);
    // The app starts no movement of its own for the pill: nsh runs it, with its spring (at once with reduced motion).
    expect(await moves()).toEqual([]);
    // Idle: no timer and no frame runs of its own.
    const idle = app.workCounts();
    await app.clock?.runFor(5_000);
    expect(app.workCounts().commits).toBe(idle.commits);
  });

  test(`open and close of a row among 200 (${mode}): a person's press is one movement, the rows above stay where they are, and the page makes no row or list again`, async () => {
    const { app, moves, counts } = await opened(reducedMotion);
    const row = app.layout("id:task:t1");
    const above = app.layout("id:tasks-filter");
    const made = await counts();
    await app.press("id:fold:t1");
    await app.waitFor("id:link-row:t1:1");
    // At the start of the movement as at its end: the row stands where it stood, and so does what is above it.
    expect(app.layout("id:task:t1")?.y).toBe(row?.y);
    expect(app.layout("id:tasks-filter")).toEqual(above);
    await app.clock?.runFor(300);
    expect(app.layout("id:task:t1")?.y).toBe(row?.y);
    expect(app.layout("id:tasks-filter")).toEqual(above);
    expect(await moves()).toEqual(reducedMotion ? [] : ["open", "content"]);
    expect(await counts()).toEqual(made);
    await app.press("id:fold:t1");
    await app.waitFor("id:link-row:t1:1", { state: "gone" });
    expect(await moves()).toEqual(reducedMotion ? [] : ["open", "content", "close"]);
    expect(app.layout("id:task:t1")).toEqual(row);
    expect(await counts()).toEqual(made);
    // Idle after the movement: nothing runs of its own.
    const idle = app.workCounts();
    await app.clock?.runFor(5_000);
    expect(app.workCounts().commits).toBe(idle.commits);
  });

  test(`a change by an event starts no movement (${mode}): a task read again while its row is open, and the filter read in the background, draw the row and move nothing`, async () => {
    const { app, moves } = await opened(reducedMotion);
    await app.press("id:fold:t1");
    await app.waitFor("id:link-row:t1:1");
    const before = await moves();
    await app.press("id:ctl:rename");
    await app.waitFor("text:Four icons, renamed");
    expect(await moves()).toEqual(before);
    expect(app.shows("id:link-row:t1:1")).toBe(true);
  });

  test(`a row built again by an event within the second of a copy draws the check as it stands and starts no fade (${mode})`, async () => {
    const { app, moves } = await opened(reducedMotion);
    await app.press("id:col-id:t1");
    await app.waitFor("id:copied:t1");
    expect(await moves()).toEqual(["check"]);
    await app.clock?.runFor(300);
    // An event changes the task: its row is built again, with the check still standing.
    await app.press("id:ctl:rename");
    await app.waitFor("text:Four icons, renamed");
    expect(app.shows("id:copied:t1")).toBe(true);
    expect(await moves()).toEqual(["check"]);
    // The second goes on to its end from the first copy, and the check goes out once.
    await app.clock?.runFor(COPIED_MS);
    await app.waitFor("id:copied:t1", { state: "gone" });
    expect(await moves()).toEqual(["check", "check-out"]);
  });

  test(`the check after a copy (${mode}): it fades in and stays a second, with reduced motion too`, async () => {
    const { app, moves } = await opened(reducedMotion);
    await app.press("id:col-id:t1");
    await app.waitFor("id:copied:t1");
    expect(await moves()).toEqual(["check"]);
    await app.clock?.runFor(COPIED_MS - 300);
    expect(app.shows("id:copied:t1")).toBe(true);
    await app.clock?.runFor(300);
    await app.waitFor("id:copied:t1", { state: "gone" });
  });
}

test("a press draws the same with a movement as without one: the work of opening a row is the same with reduced motion on and off", async () => {
  const drawn: { commits: number; ops: number; rows: number; list: number }[] = [];
  for (const reducedMotion of [false, true]) {
    const { app, counts } = await opened(reducedMotion);
    const made = await counts();
    const work = app.workCounts();
    await app.press("id:fold:t1");
    await app.waitFor("id:link-row:t1:1");
    await app.clock?.runFor(300);
    const after = app.workCounts();
    const now = await counts();
    drawn.push({ commits: after.commits - work.commits, ops: after.ops - work.ops, rows: now.rows - made.rows, list: now.list - made.list });
  }
  // The same commits and the same rows and lists made; the movement's own fade of the opened content costs a few operations of the one commit.
  expect(drawn[0]?.commits).toBe(drawn[1]?.commits);
  expect(drawn[0]?.rows).toBe(drawn[1]?.rows);
  expect(drawn[0]?.list).toBe(drawn[1]?.list);
  expect((drawn[0]?.ops ?? 0) - (drawn[1]?.ops ?? 0)).toBeLessThanOrEqual(8);
  expect(drawn[0]?.list).toBe(0);
});

test("switching the filter among 200 tasks does the same work with the pill moving as without it: commits, rows and lists made are equal with reduced motion on and off", async () => {
  const drawn: { commits: number; ops: number; rows: number; list: number }[] = [];
  for (const reducedMotion of [false, true]) {
    const { app, counts } = await opened(reducedMotion);
    const made = await counts();
    const work = app.workCounts();
    await app.press("id:filter:done");
    await app.waitFor("id:filter:done");
    await app.clock?.runFor(300);
    await app.press("id:filter:active");
    await app.clock?.runFor(300);
    const after = app.workCounts();
    const now = await counts();
    drawn.push({ commits: after.commits - work.commits, ops: after.ops - work.ops, rows: now.rows - made.rows, list: now.list - made.list });
  }
  expect(drawn[0]?.commits).toBe(drawn[1]?.commits);
  expect(drawn[0]?.rows).toBe(drawn[1]?.rows);
  expect(drawn[0]?.list).toBe(drawn[1]?.list);
  expect(Math.abs((drawn[0]?.ops ?? 0) - (drawn[1]?.ops ?? 0))).toBeLessThanOrEqual(8);
  // Pinned: the two switches rebuild 22 rows and 2 lists in 4 commits (a switch makes the rows near the screen, not the 200).
  expect(drawn[0]).toMatchObject({ commits: 4, rows: 22, list: 2 });
});
