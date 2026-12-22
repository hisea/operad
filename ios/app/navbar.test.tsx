// The pages' top bar (`nsh test navbar.test.tsx`): the title is centred on the screen whatever stands at its sides,
// and a title that needs the room takes the back label's first, then ends in an ellipsis.
import { expect, open, test, type App } from "nsh/test";

function frameOf(app: App, selector: string): { x: number; y: number; width: number; height: number } {
  const found = app.layout(selector);
  if (found === null) throw new Error(`${selector} is not on screen`);
  return found;
}

const centreOf = (app: App, selector: string): number => frameOf(app, selector).x + frameOf(app, selector).width / 2;
// The bar spans the screen.
const screenCentre = (app: App): number => centreOf(app, "id:nav-bar");
const offCentre = (app: App): number => Math.abs(centreOf(app, "id:title") - screenCentre(app));
const openBar = (): Promise<App> => open("./navbar-check.tsx", { platform: "ios" });

test("a short title is centred on the screen beside a long back label", async () => {
  const app = await openBar();
  expect(offCentre(app)).toBeLessThanOrEqual(1);
  const label = frameOf(app, "id:back-label");
  expect(label.width).toBeGreaterThan(30);
  expect(label.x + label.width).toBeLessThanOrEqual(frameOf(app, "id:title").x);
});

test("a title that needs the room shortens the back label first, then the arrow stands alone and the title is cut", async () => {
  const app = await openBar();
  const short = frameOf(app, "id:title").width;
  const before = frameOf(app, "id:back-label").width;

  await app.press("id:title:middle");
  const middle = frameOf(app, "id:title").width;
  expect(middle).toBeGreaterThan(short);
  expect(frameOf(app, "id:back-label").width).toBeLessThan(before);
  expect(offCentre(app)).toBeLessThanOrEqual(1);

  await app.press("id:title:long");
  const bar = frameOf(app, "id:nav-bar");
  const long = frameOf(app, "id:title");
  const back = frameOf(app, "id:back");
  expect(app.layout("id:back-label")?.width ?? 0).toBe(0);
  expect(app.accessibility("id:back")?.label).toContain("A bot with a very long name indeed");
  expect(back.width).toBeGreaterThanOrEqual(44);
  expect(back.x + back.width).toBeLessThanOrEqual(long.x);
  expect(long.x + long.width).toBeLessThanOrEqual(frameOf(app, "id:more").x);
  // All the room two sides of 44 leave: the bar less its padding, the sides and the title's own padding.
  expect(Math.abs(long.width - (bar.width - 12 - 88 - 8))).toBeLessThanOrEqual(1);
  expect(offCentre(app)).toBeLessThanOrEqual(1);
});

test("a wider right side keeps the title centred and clear of it", async () => {
  const app = await openBar();
  await app.press("id:right:id");
  await app.press("id:title:long");
  const title = frameOf(app, "id:title");
  expect(title.x + title.width).toBeLessThanOrEqual(frameOf(app, "id:wide").x);
  expect(offCentre(app)).toBeLessThanOrEqual(1);
});
