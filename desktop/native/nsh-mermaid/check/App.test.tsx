// `nsh test` builds a headless runner with the module: mermaid runs for real.
import { expect, open, test } from "nsh/test";

test("draws a mermaid diagram as an image", async () => {
  const app = await open("./App.tsx");
  await app.press("Draw diagram");
  await app.waitFor("text:drawn");
  expect(app.shows("id:diagram")).toBe(true);
});

test("bad mermaid gives the short text and no image", async () => {
  const app = await open("./App.tsx");
  await app.press("Draw bad diagram");
  await app.waitFor("text:the diagram could not be drawn");
  expect(app.shows("id:diagram")).toBe(false);
});
