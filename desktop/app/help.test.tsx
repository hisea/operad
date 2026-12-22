// `nsh test`: the Help page (help-check.tsx) on the manual the app carries. The page has no board.
import { expect, open, test } from "nsh/test";

const options = { platform: "macos", width: 1280, height: 800, clock: {} } as const;

async function opened() {
  const app = await open("./help-check.tsx", options);
  await app.waitFor("id:note-title");
  return app;
}

/** Whether the page is open: its row is chosen, and its title is in the bar and over its text. */
const reads = (app: Awaited<ReturnType<typeof opened>>, page: string, title: string): boolean =>
  app.accessibility(`id:page:${page}`)?.selected === true && app.count(`id:help-reader >> text:${title}`) >= 2;

test("the index is open first, and the list has the pages under the index's headings", async () => {
  const app = await opened();
  expect(app.shows("id:help-list >> text:Help")).toBe(true);
  expect(reads(app, "index.md", "operad user manual")).toBe(true);
  expect(app.accessibility("id:help-search")?.label).toBe("Search the manual");
  const start = app.layout("id:help-list >> text:Start");
  const quickstart = app.layout("id:page:quickstart.md");
  const bots = app.layout("id:page:bots.md");
  expect((quickstart?.y ?? 0) > (start?.y ?? Number.POSITIVE_INFINITY)).toBe(true);
  expect((bots?.y ?? 0) > (quickstart?.y ?? Number.POSITIVE_INFINITY)).toBe(true);
});

test("a press in the list opens a page, and a link in its text leads to another page, not to the browser", async () => {
  const app = await opened();
  await app.press("id:page:quickstart.md");
  await app.waitUntil(() => reads(app, "quickstart.md", "Quickstart"));
  await app.press("id:note-text >> text:Projects");
  await app.waitUntil(() => reads(app, "projects.md", "Projects"));
  expect(app.texts()).toContain("opened ");
});

test("an https link opens in the browser, and the page stays", async () => {
  const app = await opened();
  await app.press("id:page:quickstart.md");
  await app.waitUntil(() => reads(app, "quickstart.md", "Quickstart"));
  await app.press("id:note-text >> text:Bun");
  await app.waitFor("text:opened https://bun.com");
  expect(reads(app, "quickstart.md", "Quickstart")).toBe(true);
});

test("the search lists the pages that hold the words with a line of each; a press opens one; no page says so", async () => {
  const app = await opened();
  await app.type("id:help-search", "stallSecs");
  await app.waitFor("id:hit:settings-agents.md");
  expect(app.shows("id:page:quickstart.md")).toBe(false);
  await app.press("id:hit:settings-agents.md");
  await app.waitUntil(() => app.count("id:help-reader >> text:Agents settings") >= 2);
  await app.clear("id:help-search");
  await app.waitUntil(() => reads(app, "settings-agents.md", "Agents settings"));
  await app.type("id:help-search", "zzzz");
  await app.waitFor("id:help-nothing");
});

test("the page's own words are in the app's language", async () => {
  const app = await opened();
  await app.press("id:ctl:zh");
  await app.waitFor("id:help-list >> text:帮助");
  expect(app.accessibility("id:help-search")?.label).toBe("搜索手册");
});

test("in a narrow window the list shows alone, a page takes its place, and the back button leads to the list", async () => {
  const app = await open("./help-check.tsx", { ...options, width: 760 });
  await app.waitFor("id:help-list");
  expect(app.shows("id:help-reader")).toBe(false);
  await app.press("id:page:bots.md");
  await app.waitFor("id:help-reader");
  expect(app.shows("id:help-list")).toBe(false);
  await app.press("id:back");
  await app.waitFor("id:help-list");
});
