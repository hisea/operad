// `nsh test`: the Tasks page (tasks-check.tsx) on the owner's numbers: 443 done, 89 closed and 15 open tasks. Only
// the rows near the visible part are made, a filter that was read is shown at once, and a press draws the list once.
import { expect, open, test } from "nsh/test";

const options = { platform: "macos", width: 1200, height: 800, clock: {} } as const;

async function opened() {
  const app = await open("./tasks-check.tsx", options);
  await app.waitFor("id:group:pending");
  const counts = async (): Promise<{ rows: number; list: number; waits: number; calls: string[] }> => {
    await app.press("id:ctl:count");
    const text = app.texts().find((line) => line.startsWith("rows ")) ?? "";
    const [rows, list, waits] = [/rows (\d+)/, /list (\d+)/, /waits (\d+)/].map((pattern) => Number(pattern.exec(text)?.[1]));
    const calls = (app.texts().find((line) => line.startsWith("calls")) ?? "").split(" ").slice(1);
    return { rows: rows ?? -1, list: list ?? -1, waits: waits ?? -1, calls };
  };
  return { app, counts };
}

test("Done with 443 tasks makes a few rows, and Active asks the server for the open tasks only", async () => {
  const { app, counts } = await opened();
  expect((await counts()).calls).toEqual(["pending+working+queued", "queued"]);
  await app.press("id:ctl:zero");
  await app.press("id:filter:done");
  await app.waitFor("id:group:done");
  await app.waitFor("id:task:d000");
  const now = await counts();
  expect(now.rows).toBeLessThan(40);
  expect(app.shows("id:task:d300")).toBe(false);
  expect(app.texts()).toContain("443");
  // Only the queued tasks' own read stays as it was: a press on a filter reads that filter alone.
  expect(now.calls).toEqual(["done"]);
});

test("a press marks the filter at once and draws the list once; going back shows the rows without waiting", async () => {
  const { app, counts } = await opened();
  await app.press("id:filter:done");
  await app.waitFor("id:task:d000");
  await app.press("id:ctl:hold");
  await app.press("id:ctl:zero");
  await app.press("id:filter:active");
  expect(app.accessibility("id:filter:active")?.selected).toBe(true);
  // The server's answer is held back, and the rows of Active are there.
  expect(app.shows("id:task:p000")).toBe(true);
  const back = await counts();
  expect(back.list).toBe(1);
  await app.press("id:filter:done");
  expect(app.shows("id:task:d000")).toBe(true);
  expect((await counts()).list).toBe(2);
  await app.press("id:ctl:release");
  await app.press("id:ctl:count");
  // The quiet reads that came back with what was shown draw nothing more.
  expect((await counts()).list).toBe(2);
});

test("a filter that was never read shows its loading state, not the rows of another filter", async () => {
  const { app } = await opened();
  await app.press("id:ctl:hold");
  await app.press("id:filter:closed");
  expect(app.accessibility("id:filter:closed")?.selected).toBe(true);
  expect(app.shows("text:…")).toBe(true);
  expect(app.shows("id:task:p000")).toBe(false);
  expect(app.shows("id:group:pending")).toBe(false);
  await app.press("id:ctl:release");
  await app.waitFor("id:task:c000");
});

test("a quiet read brings a shown filter up to date", async () => {
  const { app } = await opened();
  await app.press("id:filter:done");
  await app.waitFor("id:task:d001");
  await app.press("id:filter:active");
  await app.waitFor("id:group:pending");
  await app.press("id:ctl:change");
  await app.press("id:ctl:hold");
  await app.press("id:filter:done");
  // The answer before is shown while the read is on its way.
  expect(app.shows("text:task d001")).toBe(true);
  await app.press("id:ctl:release");
  await app.waitFor("text:d001 renamed");
});

test("the list keeps its scroll position through a read, and the waiting tasks are worked out once for each read", async () => {
  const { app, counts } = await opened();
  await app.press("id:filter:done");
  await app.waitFor("id:task:d000");
  await app.scroll("id:tasks-scroll", 3000);
  await app.waitUntil(() => !app.shows("id:task:d000"));
  const rowsAt = app.texts().find((line) => /^d\d{3}$/.test(line));
  expect(rowsAt).not.toBe("d000");
  await app.press("id:ctl:zero");
  await app.press("id:ctl:emit");
  await app.press("id:ctl:count");
  expect(app.texts().find((line) => /^d\d{3}$/.test(line))).toBe(rowsAt);
  // The queued tasks were read again: the index of who waits for whom is made once for that, not for each row.
  expect((await counts()).waits).toBeLessThanOrEqual(1);
});

test("the keyboard goes through the rows past those that were made first, and the page follows the focus", async () => {
  const { app } = await opened();
  await app.press("id:filter:done");
  await app.waitFor("id:open:d000");
  const last = (): number => Math.max(...app.texts().filter((line) => /^d\d{3}$/.test(line)).map((line) => Number(line.slice(1))));
  const first = last();
  for (let step = 0; step < 80; step += 1) await app.keyboard.press("tab");
  // The focus went on to rows that did not exist at first, and the page followed it.
  expect(last()).toBeGreaterThan(first + 10);
});

test("a read that changes a task inside a row draws neither the list nor the other rows again", async () => {
  const { app, counts } = await opened();
  await app.press("id:filter:done");
  await app.waitFor("id:task:d001");
  await app.press("id:ctl:zero");
  await app.press("id:ctl:change");
  await app.press("id:ctl:emit");
  await app.waitFor("text:d001 renamed");
  const now = await counts();
  expect(now.list).toBe(0);
  expect(now.rows).toBeLessThan(3);
});
