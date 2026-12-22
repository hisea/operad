// `nsh test`: the task id pill alone (the pages' own use of it is in App.test.tsx).
// The clock is the test's: a second passes when the test waits it.
import { expect, open, test } from "nsh/test";
import { firstFamily } from "../src/logic/fonts";
import { MOTION_MS } from "../src/logic/motion";

const options = { platform: "macos", width: 600, height: 700, clock: {}, colorScheme: "light" } as const;
const BAR = "id:bar-id";
const ID = "261218-fsd1";
const ROW_ID = "id:row >> id:id:261217-xpwm";
const opened = (app: { texts(): string[] }): string => app.texts().find((text) => text.startsWith("opened")) ?? "";

const COLORS = {
  light: { ink: "#1a1a1e", mid: "#4d4d56", ok: "#1d7a4b", tint: "#1a1a1e0f", hover: "#1a1a1e1c" },
  dark: { ink: "#ededf0", mid: "#bebec7", ok: "#62c795", tint: "#ededf00f", hover: "#ededf01c" },
} as const;

for (const scheme of ["light", "dark"] as const) {
  test(`${scheme}: the pill is mono 12px, 20px high, 6px at the sides, radius 5, ink at 6% and 11% under the pointer`, async () => {
    const app = await open("./taskid-check.tsx", { ...options, colorScheme: scheme });
    const colors = COLORS[scheme];
    expect(app.layout(BAR)?.height).toBe(20);
    expect(app.layout(`${BAR} >> text:${ID}`)?.x).toBe((app.layout(BAR)?.x ?? 0) + 6);
    expect(app.layout(BAR)?.width).toBe((app.layout(`${BAR} >> text:${ID}`)?.width ?? 0) + 12);
    expect(app.viewStyle(BAR)).toMatchObject({ backgroundColor: colors.tint, cornerRadii: [5, 5, 5, 5] });
    const idStyle = app.spanStyle(`${BAR} >> text:${ID}`);
    expect({ ...idStyle, fontFamily: firstFamily(idStyle.fontFamily ?? "") }).toMatchObject({ fontFamily: "JetBrains Mono", fontSize: 12, color: `${colors.mid}ff` });
    await app.hover(BAR);
    expect(app.viewStyle(BAR)?.backgroundColor).toBe(colors.hover);
    expect(app.spanStyle(`${BAR} >> text:${ID}`).color).toBe(`${colors.ink}ff`);
  });
}

test("inside a line of text the pill is 18px high", async () => {
  const app = await open("./taskid-check.tsx", options);
  expect(app.layout(ROW_ID)?.height).toBe(18);
  expect(app.layout(ROW_ID)?.width).toBe(app.layout(BAR)?.width);
});

test("a click copies the full id; the check mark and Copied stand a second in place of the invisible id, and a second click starts the second again", async () => {
  const app = await open("./taskid-check.tsx", options);
  const rest = app.layout(BAR);
  expect(app.count(`id:copied:${ID}`)).toBe(0);
  expect(app.count(`id:copied-word:${ID}`)).toBe(0);
  await app.press(BAR);
  expect(app.clipboard()).toBe(ID);
  expect(app.count(`id:copied:${ID}`)).toBe(1);
  expect(app.count(`id:copied-word:${ID}`)).toBe(1);
  expect(app.shows(`id:copied-word:${ID}`)).toBe(true);
  expect(app.texts()).toContain("Copied");
  // The word is in the interface font, in ink.
  expect(app.spanStyle(`${BAR} >> text:Copied`)).toMatchObject({ color: "#1a1a1eff" });
  expect(app.spanStyle(`${BAR} >> text:Copied`).fontFamily?.startsWith("Geist")).toBe(true);
  // The pill keeps exactly its rest frame while the id is laid out and invisible under the mark.
  expect(app.layout(BAR)).toEqual(rest);
  await app.wait(600);
  await app.press(BAR);
  await app.wait(600);
  expect(app.count(`id:copied:${ID}`)).toBe(1);
  expect(app.count(`id:copied-word:${ID}`)).toBe(1);
  await app.wait(400);
  // The second is over: the check goes out in its fade (100 ms) and the id stays hidden under it, so it does not draw through the fading check.
  expect(app.count(`id:copied:${ID}`)).toBe(1);
  expect(app.shows(`${BAR} >> text:${ID}`)).toBe(false);
  await app.clock?.runFor(MOTION_MS.copyOut);
  await app.waitFor(`id:copied:${ID}`, { state: "gone" });
  // The fade has ended: the check is gone and the id is drawn.
  expect(app.shows(`${BAR} >> text:${ID}`)).toBe(true);
  expect(app.spanStyle(`${BAR} >> text:${ID}`).color).toBe("#4d4d56ff");
  expect(app.count(`id:copied:${ID}`)).toBe(0);
  expect(app.count(`id:copied-word:${ID}`)).toBe(0);
  expect(app.layout(BAR)).toEqual(rest);
});

test("when the id is too short for the mark and the word together only the mark is shown; the word is never cut", async () => {
  const app = await open("./taskid-check.tsx", options);
  const rest = app.layout("id:short-id");
  const after = app.layout("id:short-after");
  await app.press("id:short-id");
  expect(app.clipboard()).toBe("t1-2");
  expect(app.count("id:copied:t1-2")).toBe(1);
  expect(app.count("id:copied-word:t1-2")).toBe(0);
  expect(app.layout("id:short-id")).toEqual(rest);
  expect(app.layout("id:short-after")).toEqual(after);
  await app.wait(1000);
  expect(app.count("id:copied:t1-2")).toBe(0);
});

test("in a row, the table and a bar the mark and word move nothing beside the pill and keep its width and height", async () => {
  const app = await open("./taskid-check.tsx", options);
  const after = app.layout("id:cell-after");
  const cell = app.layout("id:cell-id");
  const line = app.layout(ROW_ID);
  const lineAfter = app.layout("id:row >> id:line");
  await app.press("id:cell-id");
  await app.press(ROW_ID);
  expect(app.count("id:copied:261218-fsd1")).toBe(1);
  expect(app.count("id:copied:261217-xpwm")).toBe(1);
  expect(app.layout("id:cell-after")).toEqual(after);
  expect(app.layout("id:cell-id")?.x).toBe(cell?.x);
  expect(app.layout("id:cell-id")?.width).toBe(cell?.width);
  expect(app.layout(ROW_ID)?.x).toBe(line?.x);
  expect(app.layout(ROW_ID)?.width).toBe(line?.width);
  expect(app.layout("id:row >> id:line")).toEqual(lineAfter);
  const bar = app.layout(BAR);
  const next = app.layout("id:after");
  await app.press(BAR);
  expect(app.layout(BAR)?.x).toBe(bar?.x);
  expect(app.layout(BAR)?.width).toBe(bar?.width);
  expect(app.layout(BAR)?.height).toBe(bar?.height);
  expect(app.layout("id:after")?.x).toBe(next?.x);
});

test("when the copy fails there is no check mark", async () => {
  const app = await open("./taskid-check.tsx", { ...options, modules: { nsh: { "Clipboard.writeText": () => "failed" } } });
  await app.press(BAR);
  expect(app.clipboard()).toBeNull();
  expect(app.count(`id:copied:${ID}`)).toBe(0);
});

test("the label is the word Copy and the id", async () => {
  const app = await open("./taskid-check.tsx", options);
  expect(app.accessibility(BAR)?.label).toBe(`Copy ${ID}`);
  expect(app.accessibility(ROW_ID)?.label).toBe("Copy 261217-xpwm");
});

test("a successful copy announces the word, and a failed one does not", async () => {
  const announced: string[] = [];
  const app = await open("./taskid-check.tsx", { ...options, modules: { nsh: { announce: (message: string) => void announced.push(message) } } });
  await app.press(BAR);
  expect(announced).toEqual(["Copied"]);
  const failedAnnounced: string[] = [];
  const failed = await open("./taskid-check.tsx", {
    ...options,
    modules: { nsh: { "Clipboard.writeText": () => "failed", announce: (message: string) => void failedAnnounced.push(message) } },
  });
  await failed.press(BAR);
  expect(failedAnnounced).toEqual([]);
});

test("a pill in a row takes the click: the row does not open; a click elsewhere in the row opens it", async () => {
  const app = await open("./taskid-check.tsx", options);
  await app.press(ROW_ID);
  expect(app.clipboard()).toBe("261217-xpwm");
  expect(opened(app)).toBe("opened ");
  await app.press("id:row", { position: { x: 5, y: 5 } });
  expect(opened(app)).toBe("opened row");
});

test("the pill in a row is not a Tab stop; the one in a bar is, and Return or Space copies", async () => {
  const app = await open("./taskid-check.tsx", options);
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  expect(app.clipboard()).toBe(ID);
  await app.wait(1000);
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  expect(opened(app)).toBe("opened row");
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  expect(opened(app)).toBe("opened row,next");
  const spaced = await open("./taskid-check.tsx", { ...options, clipboard: "x" });
  await spaced.keyboard.press("tab");
  await spaced.keyboard.press("space");
  expect(spaced.clipboard()).toBe(ID);
});

test("a long line is cut with an ellipsis before the id, which keeps its width and stays inside the line", async () => {
  const app = await open("./taskid-check.tsx", options);
  const line = app.layout("id:long-line");
  const pill = app.layout("id:long-row >> id:id:261217-xpwm");
  const words = app.layout("id:long-line >> text:Waiting for the review of the whole native module, waiting for ");
  expect(pill?.width).toBe(app.layout(BAR)?.width);
  expect((pill?.x ?? 0) + (pill?.width ?? 0)).toBeLessThanOrEqual((line?.x ?? 0) + (line?.width ?? 0));
  expect(words?.width).toBeLessThan(300);
  expect(app.shows("id:long-row >> id:id:261217-xpwm")).toBe(true);
});

test("an id that does not fit is not drawn at all, not cut", async () => {
  const app = await open("./taskid-check.tsx", options);
  expect(app.shows("id:narrow-row >> id:id:261217-xpwm")).toBe(true);
  expect(app.shows("id:narrow-row >> id:id:261217-r7hb")).toBe(false);
});

test("a pill whose id does not fit is not drawn, so a copied pill never passes the line", async () => {
  const app = await open("./taskid-check.tsx", options);
  expect(app.shows("id:fit-row >> id:id:261217-xpwm")).toBe(false);
  const line = app.layout("id:long-line");
  await app.press("id:long-row >> id:id:261217-xpwm");
  const pill = app.layout("id:long-row >> id:id:261217-xpwm");
  expect((pill?.x ?? 0) + (pill?.width ?? 0)).toBeLessThanOrEqual((line?.x ?? 0) + (line?.width ?? 0));
});

test("the text of a line whose id does not fit uses the room and ends in an ellipsis; the id takes no width", async () => {
  const app = await open("./taskid-check.tsx", options);
  expect(app.shows("id:text-fit-row >> id:id:261217-xpwm")).toBe(false);
  const line = app.layout("id:text-fit-line");
  const words = app.layout("id:text-fit-line >> text:waiting for ");
  expect(words?.width).toBe(line?.width);
  expect(app.layout("id:fit-row >> id:fit-line")?.width).toBe(84);
});

test("it does not flicker: the same widths give the same drawing, before and after a click and a new layout", async () => {
  const app = await open("./taskid-check.tsx", options);
  const shown = (): boolean[] => ["id:long-row >> id:id:261217-xpwm", "id:fit-row >> id:id:261217-xpwm", "id:text-fit-row >> id:id:261217-xpwm"].map((id) => app.shows(id));
  const before = shown();
  await app.press("id:long-row >> id:id:261217-xpwm");
  await app.wait(1000);
  await app.setViewport(560, 700);
  await app.setViewport(600, 700);
  expect(shown()).toEqual(before);
  expect(before).toEqual([true, false, false]);
});

for (const [scheme, now] of [["light", "#35569eff"], ["dark", "#8faef0ff"]] as const) {
  test(`${scheme}: the pill the keyboard reaches has its ring in now`, async () => {
    const app = await open("./taskid-check.tsx", { ...options, colorScheme: scheme });
    expect(app.viewStyle(BAR)?.boxShadow).toBeUndefined();
    await app.keyboard.press("tab");
    const ring = app.viewStyle(BAR)?.boxShadow ?? [];
    expect(ring.length).toBeGreaterThan(0);
    expect(ring.every((layer) => layer.color === now)).toBe(true);
  });
}

// The board TaskId: the copied state has 4px between the mark and the word, and the word is in weight 500.
for (const [scale, language, word] of [
  [100, "en", "Copied"],
  [125, "en", "Copied"],
  [100, "zh-Hans", "已复制"],
  [125, "zh-Hans", "已复制"],
] as const) {
  test(`at ${scale}% in ${language}: the copied state keeps 4px between the mark and the word, the word is in weight 500 and fits the pill, which keeps its size`, async () => {
    const app = await open("./taskid-check.tsx", {
      ...options,
      storage: { scale: String(scale) },
      localeSettings: { languages: [language] },
    });
    const rest = app.layout(BAR);
    expect(app.layout(BAR)?.height).toBe((20 * scale) / 100);
    await app.press(BAR);
    const mark = app.layout(`id:copied:${ID}`);
    const text = app.layout(`id:copied-word:${ID}`);
    expect(mark === null || text === null).toBe(false);
    expect((text?.x ?? 0) - ((mark?.x ?? 0) + (mark?.width ?? 0))).toBe((4 * scale) / 100);
    expect(app.spanStyle(`${BAR} >> text:${word}`).fontWeight).toBe(500);
    // The word is whole, inside the pill, and the pill is the one it was.
    const pill = app.layout(BAR);
    expect(pill).toEqual(rest);
    expect((mark?.x ?? 0) >= (pill?.x ?? 0)).toBe(true);
    expect((text?.x ?? 0) + (text?.width ?? 0) <= (pill?.x ?? 0) + (pill?.width ?? 0)).toBe(true);
  });
}
