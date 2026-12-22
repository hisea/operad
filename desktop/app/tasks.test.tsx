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

test("a task row shows the model's display name, not its stored value", async () => {
  const { app } = await opened();
  expect(app.shows("id:col-model:p000 >> text:Opus 5.6")).toBe(true);
  expect(app.shows("id:col-model:p000 >> text:anthropic/opus")).toBe(false);
});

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
  const rows = (await counts()).rows;
  await app.press("id:ctl:release");
  await app.press("id:ctl:count");
  // The quiet reads that came back with what was shown draw nothing more, and make no row again.
  const after = await counts();
  expect(after.list).toBe(2);
  expect(after.rows).toBe(rows);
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

const drawn = (app: { texts(): string[] }): number[] => app.texts().filter((line) => /^d\d{3}$/.test(line)).map((line) => Number(line.slice(1)));

test("a press on a filter scrolls the page to its top and draws its first rows; a read of the filter in view does not scroll", async () => {
  const { app } = await opened();
  await app.press("id:filter:done");
  await app.waitFor("id:task:d000");
  await app.scroll("id:tasks-scroll", 3000);
  await app.waitUntil(() => !app.shows("id:task:d000"));
  const at = Math.min(...drawn(app));
  await app.press("id:ctl:emit");
  expect(Math.min(...drawn(app))).toBe(at);
  await app.press("id:filter:closed");
  await app.waitFor("id:task:c000");
  expect(app.layout("id:task:c000")?.clipped).toBe(false);
  expect(app.layout("id:task:c000")?.y).toBeLessThan(300);
  // The way back to a filter starts at its top too.
  await app.press("id:filter:done");
  expect(app.layout("id:task:d000")?.clipped).toBe(false);
});

test("a group's heading says the whole count, not the rows that are drawn", async () => {
  const { app } = await opened();
  await app.press("id:filter:done");
  await app.waitFor("id:task:d000");
  expect(drawn(app).length).toBeLessThan(40);
  expect(app.shows("id:group:done >> text:443")).toBe(true);
  await app.press("id:filter:closed");
  await app.waitFor("id:task:c000");
  expect(app.shows("id:group:closed >> text:89")).toBe(true);
});

test("the way back to a list whose raised row is far down shows that row raised, where it was", async () => {
  const { app } = await opened();
  await app.press("id:filter:done");
  await app.waitFor("id:task:d000");
  await app.scroll("id:tasks-scroll", 3000);
  await app.waitUntil(() => !app.shows("id:task:d000"));
  const chosen = `d${String(Math.min(...drawn(app)) + 3).padStart(3, "0")}`;
  const y = app.layout(`id:task:${chosen}`)?.y;
  await app.press(`id:open:${chosen}`);
  expect(app.texts().find((line) => line.startsWith("went "))).toBe(`went chat-${chosen}`);
  await app.press("id:ctl:leave");
  expect(app.shows("id:group:done")).toBe(false);
  await app.press("id:ctl:return");
  await app.waitFor(`id:task:${chosen}`);
  expect(app.accessibility(`id:open:${chosen}`)?.selected).toBe(true);
  expect(Math.abs((app.layout(`id:task:${chosen}`)?.y ?? -1000) - (y ?? 0))).toBeLessThan(80);
  expect(app.accessibility("id:filter:done")?.selected).toBe(true);
});

test("the focus stays on its row while the rows around it are not drawn, and Tab goes on to rows that are", async () => {
  const { app } = await opened();
  await app.press("id:filter:done");
  await app.waitFor("id:task:d000");
  // Return on the row in focus opens its chat: the chat the page went to says which row had the focus.
  const focusedChat = async (): Promise<string> => {
    const was = app.texts().find((line) => line.startsWith("went ")) ?? "";
    await app.keyboard.press("enter");
    const now = app.texts().find((line) => line.startsWith("went ")) ?? "";
    return now === was ? "" : (now.split(" ").at(-1)?.replace("chat-", "") ?? "");
  };
  // The three filters are one tab list: one stop of Tab (the arrows move along it), the first row the second.
  for (let step = 0; step < 2; step += 1) await app.keyboard.press("tab");
  expect(await focusedChat()).toBe("d000");
  await app.scroll("id:tasks-scroll", 3000);
  await app.waitUntil(() => !app.shows("id:task:d010"));
  // nsh keeps the row in focus (and a few after it) drawn when the page is scrolled away, so d000 is still there;
  // Tab goes on to the next rows one by one, and each of them is a row that is drawn.
  expect(app.shows("id:open:d000")).toBe(true);
  let after = "d000";
  for (let step = 0; step < 6; step += 1) {
    await app.keyboard.press("tab");
    after = await focusedChat();
    expect(after).toMatch(/^d\d{3}$/);
    expect(app.shows(`id:open:${after}`)).toBe(true);
  }
  expect(after).toBe("d006");
  expect(app.shows(`id:open:${after}`)).toBe(true);
});

test("a review is left out of the rows and counts until it needs the person or its reviewed task is unknown", async () => {
  const { app } = await opened();
  // r001 works and reviews p000, which is in the list: no row, and pending still counts 5.
  expect(app.shows("id:task:p000")).toBe(true);
  expect(app.shows("id:task:r001")).toBe(false);
  expect(app.shows("id:group:pending >> text:5")).toBe(true);

  await app.press("id:ctl:review-pending");
  await app.press("id:ctl:emit-review");
  await app.waitFor("id:task:r001");
  expect(app.shows("id:group:pending >> text:6")).toBe(true);
  expect(app.count("id:task:r001 >> id:bar:now")).toBe(1);
  expect(app.count("id:task:r001 >> id:bar:done")).toBe(0);

  await app.press("id:ctl:review-working");
  await app.press("id:ctl:emit-review");
  await app.waitFor("id:task:r001", { state: "gone" });
  expect(app.shows("id:group:pending >> text:5")).toBe(true);

  await app.press("id:ctl:review-ask");
  await app.press("id:ctl:emit-review");
  await app.waitFor("id:task:r001");
  expect(app.shows("id:group:working >> text:6")).toBe(true);
  await app.press("id:ctl:review-unask");
  await app.press("id:ctl:emit-review");
  await app.waitFor("id:task:r001", { state: "gone" });

  await app.press("id:ctl:review-unknown");
  await app.press("id:ctl:emit-review");
  await app.waitFor("id:task:r001");
  expect(app.shows("id:group:working >> text:6")).toBe(true);
});

test("a server without reviewOf keeps the review row and its four steps as before", async () => {
  const { app } = await opened();
  expect(app.shows("id:task:r001")).toBe(false);
  await app.press("id:ctl:review-old");
  await app.press("id:ctl:emit-review");
  await app.waitFor("id:task:r001");
  expect(app.count("id:task:r001 >> id:bar:done")).toBe(1);
  expect(app.count("id:task:r001 >> id:bar:now")).toBe(1);
  expect(app.count("id:task:r001 >> id:bar:todo")).toBe(2);
});

test("a row has a bar for each step the server says its task has", async () => {
  const { app } = await opened();
  await app.press("id:ctl:steps-bot");
  await app.press("id:ctl:emit-review");
  await app.waitFor("id:task:r001");
  expect(["done", "now", "todo"].map((bar) => app.count(`id:task:r001 >> id:bar:${bar}`))).toEqual([0, 1, 0]);

  await app.press("id:ctl:steps-unchecked");
  await app.press("id:ctl:emit-review");
  await app.waitFor("id:task:r001 >> id:bar:todo");
  expect(["done", "now", "todo"].map((bar) => app.count(`id:task:r001 >> id:bar:${bar}`))).toEqual([0, 1, 1]);
});

test("a review row comes and goes with the change stream without drawing the other rows again", async () => {
  const { app, counts } = await opened();
  await app.press("id:ctl:review-pending");
  await app.press("id:ctl:emit-review");
  await app.waitFor("id:task:r001");

  await app.press("id:ctl:zero");
  await app.press("id:ctl:review-working");
  await app.press("id:ctl:emit-review");
  await app.waitFor("id:task:r001", { state: "gone" });
  const gone = await counts();
  // At most the changed review row was drawn once before it went; no other row was made again.
  expect(gone.rows).toBeLessThanOrEqual(1);

  await app.press("id:ctl:zero");
  await app.press("id:ctl:review-pending");
  await app.press("id:ctl:emit-review");
  await app.waitFor("id:task:r001");
  const came = await counts();
  expect(came.rows).toBe(1);
});

test("a review is left out of the Done and Closed filters too, and not counted", async () => {
  const { app } = await opened();
  await app.press("id:ctl:review-done");
  await app.press("id:filter:done");
  await app.waitFor("id:task:d000");
  expect(app.shows("id:task:r001")).toBe(false);
  expect(app.shows("id:group:done >> text:443")).toBe(true);

  await app.press("id:ctl:review-closed");
  await app.press("id:filter:closed");
  await app.waitFor("id:task:c000");
  expect(app.shows("id:task:r001")).toBe(false);
  expect(app.shows("id:group:closed >> text:89")).toBe(true);
});
