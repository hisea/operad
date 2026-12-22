// `nsh test`: what nsh can do about fonts and the scale of the window, asked
// of a smallest view (fonts-check.tsx). The Settings page's Fonts section is
// built on these answers; a test here says so when nsh changes one.
import { expect, open, test } from "nsh/test";
import { firstFamily } from "../src/logic/fonts";

const options = { platform: "macos", width: 800, height: 700, clock: {} } as const;

test("a view can name a family installed on the system, and nsh reports the family it was asked for", async () => {
  const app = await open("./fonts-check.tsx", options);
  expect(app.spanStyle("text:named by its family").fontFamily).toBe("Menlo");
  // nsh does not say whether the system has it: the headless run measures no glyphs, and a missing family is reported as asked.
  expect(app.spanStyle("text:named but not installed").fontFamily).toBe("No Such Family");
});

test("the app cannot list the installed families: nsh has a font scale and a way to register a font, and no list", async () => {
  const app = await open("./fonts-check.tsx", options);
  expect(app.texts()).toContain("fontScale registerFont setFontScale");
});

test("a changed font token changes a running window", async () => {
  const app = await open("./fonts-check.tsx", options);
  expect(firstFamily(app.spanStyle("text:from the theme").fontFamily ?? "")).toBe("Geist");
  await app.press("id:theme");
  expect(firstFamily(app.spanStyle("text:from the theme").fontFamily ?? "")).toBe("Courier New");
  // The text that named its family is not the theme's.
  expect(app.spanStyle("text:named by its family").fontFamily).toBe("Menlo");
});

test("nsh has no whole-window scale for TypeScript: the font scale grows text alone, and a transform grows no layout", async () => {
  const app = await open("./fonts-check.tsx", options);
  const size = app.spanStyle("text:from the theme").fontSize;
  const box = app.layout("id:box");
  const padded = app.layout("id:padded");
  await app.press("id:scale");
  expect(app.spanStyle("text:from the theme").fontSize).toBe(size * 1.25);
  // Lengths, paddings and every size in a class stay as they are.
  expect(app.layout("id:box")).toMatchObject({ width: box?.width, height: box?.height });
  expect(app.layout("id:padded")?.height).toBe(padded?.height);
  expect(app.layout("id:inner")?.width).toBe(16);
  // A transform draws a view larger, and lays nothing out again.
  const zoomed = app.layout("id:zoomed");
  await app.press("id:zoom");
  expect(app.layout("id:zoomed")).toMatchObject({ width: zoomed?.width, height: zoomed?.height });
});

test("a terminal works out its columns and rows again when its font size changes", async () => {
  const app = await open("./fonts-check.tsx", options);
  await app.waitUntil(() => app.texts().some((line) => /^cells \d+x\d+$/.test(line)));
  const before = app.texts().find((line) => line.startsWith("cells "));
  await app.press("id:bigger");
  await app.waitUntil(() => app.texts().some((line) => line.startsWith("cells ") && line !== before));
  const [cols, rows] = (app.texts().find((line) => line.startsWith("cells "))?.slice(6).split("x") ?? []).map(Number);
  const [wasCols, wasRows] = (before?.slice(6).split("x") ?? []).map(Number);
  expect((cols ?? 0) < (wasCols ?? 0) && (rows ?? 0) < (wasRows ?? 0)).toBe(true);
});
