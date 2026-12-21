// `nsh test`: the second drawing of the scheduled tasks (boards TasksScheduled and ScheduledTask): measured position and style, in both
// languages, at 90 and 125 %, in light and dark (scheduled-check.tsx).
import { expect, open, test } from "nsh/test";

const options = { platform: "macos", width: 1200, height: 800, clock: {} } as const;

const MATRIX = [90, 125].flatMap((scale) =>
  (["en", "zh"] as const).flatMap((language) => (["light", "dark"] as const).map((scheme) => ({ scale, language, scheme }))),
);

async function drawn(scale: number, language: "en" | "zh", scheme: "light" | "dark") {
  const app = await open("./scheduled-check.tsx", { ...options, colorScheme: scheme, storage: { scale: String(scale) } });
  await app.waitFor("id:filter:scheduled");
  if (language === "zh") {
    await app.press("id:ctl:zh");
    await app.press("id:ctl:remount");
    await app.waitFor("id:filter:scheduled");
  }
  await app.press("id:filter:scheduled");
  await app.waitFor("id:scheduled:s-packages");
  return app;
}

type Drawn = Awaited<ReturnType<typeof drawn>>;
const box = (app: Drawn, selector: string) => {
  const found = app.layout(selector);
  if (found === null) throw new Error(`no ${selector}`);
  return found;
};

// The colours of the theme are read from text that has them: the title is ink, the rule weak, the next time mid.
// r000 waits with its checks failed (pending, failed); r003 was closed after a failure; r001 and r002 are done.
const WORDS = {
  en: { rule: "Weekdays at 18:30 (Europe/Paris)", next: "Next: tomorrow at 09:00", checks: "Checks failed", closed: "Closed", done: "Done" },
  zh: { rule: "工作日 18:30 (Europe/Paris)", next: "下一次：明天 09:00", checks: "测试失败", closed: "已关闭", done: "完成" },
} as const;

function quietAndLoud(app: Drawn, page: boolean, language: "en" | "zh"): void {
  const words = WORDS[language];
  const ink = app.spanStyle(page ? "text:Check for outdated packages" : "id:title:s-packages >> text:Check for outdated packages").color;
  // On the list the rule is weak and the next time mid; on the page the rule is mid and the next time weak.
  const rule = app.spanStyle(`${page ? "id:rule" : "id:rule:s-packages"} >> text:${words.rule}`).color;
  const next = app.spanStyle(`${page ? "id:next" : "id:next:s-packages"} >> text:${words.next}`).color;
  const weak = page ? next : rule;
  const mid = page ? rule : next;
  expect(new Set([ink, weak, mid]).size).toBe(3);
  // The line's time stands two before its id in the texts: the time, the word, the id.
  const time = (id: string): string => app.texts()[app.texts().indexOf(id) - 2] ?? "";
  const timeOf = (id: string) => app.spanStyle(`id:run-time:${id} >> text:${time(id)}`);
  const wordOf = (id: string, word: string) => app.spanStyle(`id:run-word:${id} >> text:${word}`);
  for (const [id, word] of [["r000", words.checks], ["r003", words.closed]] as const) {
    expect(timeOf(id).color).toBe(ink);
    expect(timeOf(id).fontWeight).toBe(400);
    expect(wordOf(id, word).color).toBe(ink);
    expect(wordOf(id, word).fontWeight).toBe(500);
  }
  expect(app.shows("id:run:r000 >> id:icon:state-failed")).toBe(true);
  expect(app.shows("id:run:r003 >> id:icon:state-failed")).toBe(true);
  for (const id of ["r001", "r002"]) {
    expect(timeOf(id).color).toBe(mid);
    expect(timeOf(id).fontWeight).toBe(400);
    expect(wordOf(id, words.done).color).toBe(weak);
    expect(wordOf(id, words.done).fontWeight).toBe(400);
    expect(app.shows(`id:run:${id} >> id:icon:state-done`)).toBe(true);
  }
}


for (const { scale, language, scheme } of MATRIX) {
  const name = `at ${scale}% in ${language}, ${scheme}`;
  const u = scale / 100;

  test(`${name}: the opened row and its runs are one block: one ground, one border, radius 12, the runs without a box of their own`, async () => {
    const app = await drawn(scale, language, scheme);
    await app.press("id:fold:s-packages");
    await app.waitFor("id:runs:s-packages");
    const block = app.viewStyle("id:scheduled:s-packages");
    expect(block?.backgroundColor).toBe(scheme === "light" ? "#ffffffff" : "#212126ff");
    expect(block?.cornerRadii?.length).toBe(4);
    for (const radius of block?.cornerRadii ?? []) expect(Math.abs(radius - 12 * u) < 0.01).toBe(true);
    // The ring is the block's one border.
    expect(block?.boxShadow?.[0]).toMatchObject({ x: 0, y: 0, blur: 0, spread: 1, inset: false });
    // The block is a card: the card's two layers, not the control's (dark: one layer, light: a ring of .13).
    expect(block?.boxShadow).toEqual(
      scheme === "light"
        ? [
            { x: 0, y: 0, blur: 0, spread: 1, color: "#14141e1a", inset: false },
            { x: 0, y: 1, blur: 2, spread: 0, color: "#14141e0d", inset: false },
          ]
        : [
            { x: 0, y: 0, blur: 0, spread: 1, color: "#ffffff12", inset: false },
            { x: 0, y: 1, blur: 3, spread: 0, color: "#00000040", inset: false },
          ],
    );
    const runs = app.viewStyle("id:runs:s-packages");
    expect(runs?.backgroundColor).toBeUndefined();
    expect(runs?.boxShadow).toBeUndefined();
    expect(runs?.cornerRadii).toBeUndefined();
    // Only the hairline above the runs.
    expect(runs?.borderWidths).toEqual([1, 0, 0, 0]);
    expect(runs?.borderColors?.[0]).toBe(scheme === "light" ? "#1a1a1e17" : "#ededf017");
    const outer = box(app, "id:scheduled:s-packages");
    const list = box(app, "id:runs:s-packages");
    expect(list.y >= outer.y && list.y + list.height <= outer.y + outer.height).toBe(true);
    // The left edge is the title's; the right edge is 16 from the block's (each edge is a whole pixel, so the gap is within 1 of 16 * u).
    expect(list.x).toBe(box(app, "id:title:s-packages").x);
    expect(Math.abs(outer.x + outer.width - (list.x + list.width) - 16 * u) <= 1).toBe(true);
    // The closed row keeps its look: no ground of its own and no shadow.
    expect(app.viewStyle("id:scheduled:s-notes")?.boxShadow).toBeUndefined();
  });

  test(`${name}: the runs are 36 high with hairlines between, then All 100 runs; opening and closing leave the rows above where they are`, async () => {
    const app = await drawn(scale, language, scheme);
    const above = box(app, "id:scheduled:s-early");
    const head = box(app, "id:open:s-packages");
    await app.press("id:fold:s-packages");
    await app.waitFor("id:runs:s-packages");
    expect(box(app, "id:scheduled:s-early")).toEqual(above);
    expect(box(app, "id:open:s-packages")).toEqual(head);
    for (const id of ["r000", "r001", "r002", "r003", "r004"]) {
      expect(Math.abs(box(app, `id:run:${id}`).height - 36 * u) <= 1).toBe(true);
      expect(app.viewStyle(`id:run:${id}`)?.borderWidths?.[0] ?? 0).toBe(id === "r000" ? 0 : 1);
    }
    expect(Math.abs(box(app, "id:all-runs:s-packages").height - 36 * u) <= 1).toBe(true);
    expect(app.viewStyle("id:all-runs:s-packages")?.borderWidths?.[0]).toBe(1);
    const last = box(app, "id:run:r004");
    expect(box(app, "id:all-runs:s-packages").y >= last.y + last.height - 1).toBe(true);
    await app.press("id:fold:s-packages");
    await app.waitUntil(() => !app.shows("id:runs:s-packages"));
    expect(box(app, "id:scheduled:s-early")).toEqual(above);
    expect(box(app, "id:open:s-packages")).toEqual(head);
  });

  test(`${name}: in the row's runs a run that went well is quiet and a failed one stands out`, async () => {
    const app = await drawn(scale, language, scheme);
    await app.press("id:fold:s-packages");
    await app.waitFor("id:runs:s-packages");
    quietAndLoud(app, false, language);
  });

  test(`${name}: on the page of the task a run that went well is quiet and a failed one stands out`, async () => {
    const app = await drawn(scale, language, scheme);
    await app.press("id:open:s-packages");
    await app.waitFor("id:month:2026-12");
    quietAndLoud(app, true, language);
  });
}
