// `nsh test`: the task id pill alone (the pages' own use of it is in App.test.tsx).
// The clock is the test's: a second passes when the test waits it.
import { expect, open, test } from "nsh/test";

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
    expect(app.spanStyle(`${BAR} >> text:${ID}`)).toMatchObject({ fontFamily: "JetBrains Mono", fontSize: 12, color: `${colors.mid}ff` });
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

test("a click copies the full id, a check mark stands a second and the id stays ink; a second click starts the second again", async () => {
  const app = await open("./taskid-check.tsx", options);
  expect(app.count(`id:copied:${ID}`)).toBe(0);
  await app.press(BAR);
  expect(app.clipboard()).toBe(ID);
  expect(app.count(`id:copied:${ID}`)).toBe(1);
  expect(app.spanStyle(`${BAR} >> text:${ID}`).color).toBe("#1a1a1eff");
  await app.wait(600);
  await app.press(BAR);
  await app.wait(600);
  expect(app.count(`id:copied:${ID}`)).toBe(1);
  await app.wait(400);
  expect(app.count(`id:copied:${ID}`)).toBe(0);
  expect(app.spanStyle(`${BAR} >> text:${ID}`).color).toBe("#4d4d56ff");
});

test("in a row or the table the check mark moves nothing beside the pill; in a bar the pill grows, as the board draws it", async () => {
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
  expect(app.layout("id:cell-id")?.width).toBe((cell?.width ?? 0) + 16);
  expect(app.layout(ROW_ID)?.x).toBe(line?.x);
  expect(app.layout("id:row >> id:line")).toEqual(lineAfter);
  expect(app.layout("id:copied:261218-fsd1")?.width).toBe(12);
  const beside = app.layout("id:room-after");
  await app.press("id:room-id");
  expect(app.count("id:copied:261218-aaaa")).toBe(1);
  expect(app.layout("id:room-after")).toEqual(beside);
  const bar = app.layout(BAR);
  const next = app.layout("id:after");
  await app.press(BAR);
  expect(app.layout(BAR)?.x).toBe(bar?.x);
  expect(app.layout(BAR)?.width).toBe((bar?.width ?? 0) + 16);
  expect(app.layout("id:after")?.x).toBe((next?.x ?? 0) + 16);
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

test("a pill whose check mark's room does not fit is not drawn, so the copied pill never passes the line", async () => {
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
  expect(app.layout("id:fit-row >> id:fit-line")?.width).toBe(91);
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
