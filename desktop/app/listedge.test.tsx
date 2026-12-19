// `nsh test`: can nsh drag an edge? A drag that goes on when the pointer
// leaves the 8px, the resize pointer, a double click, the keys, the role and
// the value, and what a drag leaves alone (the list's scroll, the sheet).
import { expect, open, test } from "nsh/test";

const options = { platform: "macos", width: 900, height: 600, clock: {} } as const;

test("a drag moves the edge, goes on outside the 8px, and is kept once at its end", async () => {
  const app = await open("./listedge-check.tsx", options);
  expect(app.layout("id:list")?.width).toBe(316);
  expect(app.layout("id:list-edge")?.width).toBe(8);
  await app.dragAndHold("id:list-edge", { x: 50 });
  expect(app.layout("id:list")?.width).toBe(366);
  expect(app.texts()).toContain("saved ");
  await app.drop();
  expect(app.layout("id:list")?.width).toBe(366);
  expect(app.texts()).toContain("saved 366");
});

test("the edge shows 3px of now only while it is dragged", async () => {
  const app = await open("./listedge-check.tsx", options);
  expect(app.count("id:list-edge-line")).toBe(0);
  await app.dragAndHold("id:list-edge", { x: 20 });
  expect(app.count("id:list-edge-line")).toBe(1);
  expect(app.layout("id:list-edge-line")?.width).toBe(3);
  await app.drop();
  expect(app.count("id:list-edge-line")).toBe(0);
});

test("a drag leaves the list's scroll and the sheet as they were", async () => {
  const app = await open("./listedge-check.tsx", options);
  await app.scroll("id:list-scroll", 300);
  const y = app.layout("id:row:5")?.y;
  expect(y).toBeLessThan(5 * 98);
  await app.drag("id:list-edge", { x: -40 });
  expect(app.layout("id:list")?.width).toBe(276);
  expect(app.layout("id:row:5")?.y).toBe(y);
  expect(app.texts()).toContain("drawn 1");
});

test("a double click puts it back and a press does not move it", async () => {
  const app = await open("./listedge-check.tsx", options);
  await app.drag("id:list-edge", { x: 60 });
  expect(app.layout("id:list")?.width).toBe(376);
  await app.press("id:list-edge");
  expect(app.layout("id:list")?.width).toBe(376);
  await app.press("id:list-edge");
  expect(app.layout("id:list")?.width).toBe(316);
});

test("the keys, the role and the value", async () => {
  const app = await open("./listedge-check.tsx", options);
  expect(app.accessibility("id:list-edge")).toMatchObject({ role: "adjustable" });
  await app.keyboard.press("tab");
  expect(app.accessibility("id:list-edge")?.value).toBe("316");
  await app.keyboard.press("right");
  expect(app.layout("id:list")?.width).toBe(332);
  expect(app.accessibility("id:list-edge")?.value).toBe("332");
  await app.keyboard.press("left");
  await app.keyboard.press("left");
  expect(app.layout("id:list")?.width).toBe(300);
  await app.keyboard.press("enter");
  expect(app.layout("id:list")?.width).toBe(316);
});

test("the dragged line is the theme's now colour", async () => {
  for (const [scheme, now] of [["light", "#35569eff"], ["dark", "#8faef0ff"]] as const) {
    const app = await open("./listedge-check.tsx", { ...options, colorScheme: scheme });
    await app.dragAndHold("id:list-edge", { x: 20 });
    expect(app.viewStyle("id:list-edge-line")?.backgroundColor).toBe(now);
    await app.drop();
  }
});

test("the 8px edge takes no press from a row or the sheet beside it", async () => {
  const app = await open("./listedge-check.tsx", options);
  const row = app.layout("id:row:0");
  const sheet = app.layout("id:sheet-press");
  expect(row !== null && row.x + row.width <= 316 - 8).toBe(true);
  await app.press("id:row:0", { position: { x: (row?.width ?? 0) - 1, y: 10 } });
  await app.press("id:sheet-press", { position: { x: 1, y: 10 } });
  expect(sheet?.x).toBe(316);
  expect(app.texts()).toContain("pressed row 0,sheet");
  expect(app.texts()).toContain("saved ");
});
