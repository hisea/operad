// Headless tests of the wiki on the phone (`nsh test wiki.test.tsx`), boards BotsWiki, Wiki, WikiFolder, WikiNote,
// WikiLinks, WikiSearch and WikiMissing: the way in, the folders, a note and its links, searching, the missing and empty
// pages, in the four themes and in Chinese. The server is a stand-in (./stand-in.ts) and the keychain a map.
import { expect, test, type App } from "nsh/test";
import { openPhone } from "./test-app";
import { READ_MS } from "./feed";
import { makeStandIn, SERVER, type StandIn } from "./stand-in";
import { MEMORY, TITLE, withWiki } from "./wiki-fixture";

interface Options {
  readonly theme?: string;
  readonly languages?: string[];
}

/** The app paired, on the Bots tab. */
async function openBots(w: StandIn, options: Options = {}): Promise<App> {
  const app = await openPhone("./tab-check.tsx", w, {
    width: 390,
    height: 844,
    clock: {},
    storage: { settings: JSON.stringify({ address: SERVER }), ...(options.theme === undefined ? {} : { theme: options.theme }) },
    languages: options.languages,
  });
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  return app;
}

async function openWiki(w: StandIn, options: Options = {}): Promise<App> {
  const app = await openBots(w, options);
  await app.press("id:open-wiki");
  return app;
}

function world(): StandIn {
  const w = makeStandIn();
  withWiki(w);
  return w;
}

function top(app: App, selector: string): number {
  const frame = app.layout(selector);
  if (frame === null) throw new Error(`${selector} is not on screen`);
  return frame.y;
}

async function openMemory(app: App): Promise<void> {
  await app.press("id:folder:学习");
  await app.press(`id:note:${MEMORY}`);
  await app.waitFor("id:note-text");
}

test("the book button of the Bots page opens the wiki: its title, the search field, folders with their counts before notes, the tabs", async () => {
  const w = world();
  const app = await openBots(w);
  expect(app.accessibility("id:open-wiki")?.label).toBe("Wiki");
  // The list of notes is asked for only once the wiki is opened.
  expect(w.wiki.reads).toEqual([]);
  await app.press("id:open-wiki");
  await app.waitFor("id:folder:学习");
  expect(app.texts()).toContain("Wiki");
  expect(app.accessibility("id:wiki-search")?.label).toBe("Search the wiki");
  expect(app.accessibility("id:back")?.label).toBe("Back: Bots");
  expect(app.shows("id:tab-bar")).toBe(true);
  expect(app.texts()).toContain("4");
  expect(top(app, "id:folder:学习") < top(app, "id:note:README.md")).toBe(true);
  expect(app.shows(`id:note:${MEMORY}`)).toBe(false);
  await app.press("id:back");
  await app.waitFor("id:open-wiki");
  expect(app.shows("id:wiki-search")).toBe(false);
});

test("a folder is a list to go into, folder by folder, with the way back to the one above", async () => {
  const app = await openWiki(world());
  await app.press("id:folder:学习");
  await app.waitFor("id:wiki-folder");
  expect(app.accessibility("id:back")?.label).toBe("Back: Wiki");
  expect(app.shows("id:tab-bar")).toBe(true);
  expect(app.shows(`id:note:${MEMORY}`)).toBe(true);
  expect(app.shows("id:note:RULES.md")).toBe(false);
  await app.press("id:folder:学习/笔记");
  await app.waitFor("id:note:学习/笔记/xMemory.md");
  expect(app.accessibility("id:back")?.label).toBe("Back: 学习");
  await app.press("id:back");
  await app.waitFor(`id:note:${MEMORY}`);
  await app.press("id:back");
  await app.waitFor("id:note:RULES.md");
});

test("a note: its name in the bar, its title once, its Markdown, and no tabs", async () => {
  const app = await openWiki(world());
  await openMemory(app);
  expect(app.accessibility("id:back")?.label).toBe("Back: 学习");
  expect(app.texts()).toContain("agent-memory");
  expect(app.texts().filter((line) => line === TITLE)).toHaveLength(1);
  const text = app.texts().join("\n");
  for (const part of ["模型没有状态", "核心判断", "写下来才算记住", "写入策略", "语义检索", "topics/tea.md"]) expect(text).toContain(part);
  // The Markdown is read, not shown as written.
  expect(text).not.toContain("## ");
  expect(text).not.toContain("|---|");
  expect(text).not.toContain("[[");
  expect(app.shows("id:code-block")).toBe(true);
  expect(app.shows("id:tab-bar")).toBe(false);
});

test("images are their description or file name, a diagram is its source, and nothing is fetched for them", async () => {
  const w = world();
  w.wiki.details["RULES.md"] = {
    ...w.wiki.details["RULES.md"],
    text: "![the layers](https://example.com/a.png)\n\n![](shots/b.png)\n\nsee ![[c.png]]\n\n```mermaid\ngraph TD; A-->B\n```\n",
  };
  const app = await openWiki(w);
  await app.press("id:note:RULES.md");
  await app.waitFor("id:note-text");
  const text = app.texts().join("\n");
  expect(text).toContain("the layers");
  expect(text).toContain("b.png");
  expect(text).toContain("see c.png");
  expect(text).toContain("graph TD; A-->B");
  expect(text).not.toContain("example.com");
});

test("a [[link]] opens its note over this one; a web link opens outside", async () => {
  const app = await openWiki(world());
  await openMemory(app);
  await app.press("text:the site");
  expect(app.openedUrls()).toEqual(["https://example.com/memory"]);
  await app.press("text:分层");
  await app.waitFor("text:The note 学习/claude-code.md.");
  expect(app.accessibility("id:back")?.label).toBe("Back: agent-memory");
  await app.press("id:back");
  await app.waitFor("id:linked-from");
});

test("Linked from counts the notes that link here, with their line, a README by its folder; a press opens one", async () => {
  const app = await openWiki(world());
  await openMemory(app);
  await app.waitFor("id:linked-from");
  expect(app.texts()).toContain("Linked from");
  expect(app.texts()).toContain("2");
  expect(app.texts()).toContain("七层记忆是这个思路的工业实现");
  expect(app.texts()).toContain("学习/README");
  await app.press("id:linked:学习/README.md");
  await app.waitFor("text:The note 学习/README.md.");
});

test("a link to a note nobody wrote opens its page, which says who links to it", async () => {
  const app = await openWiki(world());
  await openMemory(app);
  await app.press("text:记忆评测");
  await app.waitFor("id:missing");
  expect(app.texts()).toContain("There is no note named 记忆评测");
  expect(app.texts()).toContain("agent-memory links to it. Ask a bot to write it.");
  expect(app.accessibility("id:back")?.label).toBe("Back: agent-memory");
  expect(app.shows("id:tab-bar")).toBe(false);
  await app.press("id:back");
  await app.waitFor("id:linked-from");
});

test("a note the server no longer has says there is no note named it", async () => {
  const w = world();
  delete w.wiki.details["RULES.md"];
  const app = await openWiki(w);
  await app.press("id:note:RULES.md");
  await app.waitFor("id:wiki-gone");
  expect(app.texts()).toContain("There is no note named RULES");
  expect(app.shows("id:wiki-failed")).toBe(false);
});

test("a note is read again when it comes back into view", async () => {
  const w = world();
  const app = await openWiki(w);
  await openMemory(app);
  await app.press("text:分层");
  await app.waitFor("text:The note 学习/claude-code.md.");
  w.wiki.details[MEMORY] = { ...w.wiki.details[MEMORY], text: "Written again by a bot.\n", links: [] };
  await app.press("id:back");
  await app.waitFor("text:Written again by a bot.");
});

test("the field finds notes by name, with what matched marked, and searches the text, with its piece and folder", async () => {
  const w = world();
  const app = await openWiki(w);
  await app.type("id:wiki-search", "mem");
  await app.waitFor("id:found:学习/笔记/xMemory.md");
  expect(app.shows("id:folder:学习")).toBe(false);
  expect(app.texts()).toContain("学习 / 笔记");
  expect(app.spanStyle(`id:found-name:${MEMORY} >> text:mem`)?.color).not.toBe(app.spanStyle(`id:found-name:${MEMORY} >> text:agent`)?.color);
  await app.clear("id:wiki-search");
  await app.waitFor("id:folder:学习");
  await app.type("id:wiki-search", "top-5");
  await app.waitFor("id:found-text:学习/claude-code.md");
  expect(app.spanStyle("id:found-text:学习/claude-code.md >> text:top-5")?.backgroundColor).toBeDefined();
  expect(app.shows("id:tab-bar")).toBe(true);
  expect(w.wiki.reads).toContain("/v1/wiki/find?q=top-5");
  expect(w.wiki.reads).toContain("/v1/wiki/search?q=top-5");
  await app.press("id:found:学习/claude-code.md");
  await app.waitFor("text:The note 学习/claude-code.md.");
  expect(app.accessibility("id:back")?.label).toBe("Back: Wiki");
  // The way back finds the search as it was left.
  await app.press("id:back");
  expect(app.shows("id:found-text:学习/claude-code.md")).toBe(true);
});

test("a search that finds nothing says so, and one the server refuses says why and is tried again", async () => {
  const w = world();
  const app = await openWiki(w);
  await app.waitFor("id:folder:学习");
  await app.type("id:wiki-search", "zzz");
  await app.waitFor("id:wiki-nothing");
  expect(app.texts()).toContain("Nothing here");
  w.wiki.broken = "this server does not search the wiki";
  await app.clear("id:wiki-search");
  await app.type("id:wiki-search", "top-5");
  await app.waitFor("text:this server does not search the wiki");
  delete w.wiki.broken;
  await app.press("id:retry-wiki");
  await app.waitFor("id:found-text:学习/claude-code.md");
});

test("a wiki the server refuses to list says why, and Try again reads it", async () => {
  const w = world();
  w.wiki.broken = "this server has no wiki";
  const app = await openWiki(w);
  await app.waitFor("text:this server has no wiki");
  delete w.wiki.broken;
  await app.press("id:retry-wiki");
  await app.waitFor("id:folder:学习");
  expect(app.shows("id:wiki-failed")).toBe(false);
});

test("the search button of a note opens the search with the field focused, and back returns to the note", async () => {
  const app = await openWiki(world());
  await openMemory(app);
  expect(app.accessibility("id:wiki-note-search")?.label).toBe("Search the wiki");
  await app.press("id:wiki-note-search");
  await app.waitFor("id:wiki-search");
  expect(app.accessibility("id:back")?.label).toBe("Back: agent-memory");
  // Keys with no field named go to the focused one.
  for (const key of ["m", "e", "m"]) await app.keyboard.press(key);
  await app.waitFor("id:found:学习/笔记/xMemory.md");
  await app.press("id:back");
  await app.waitFor("id:linked-from");
});

test("an empty wiki says so and how it gets its first note", async () => {
  const app = await openWiki(makeStandIn());
  await app.waitFor("id:wiki-empty");
  expect(app.texts()).toContain("The wiki is empty");
  expect(app.texts()).toContain("Notes are written by your bots. Ask one to write the first note.");
  expect(app.shows("id:wiki-search")).toBe(false);
});

test("in Chinese the wiki's words are Chinese", async () => {
  const app = await openWiki(world(), { languages: ["zh-Hans"] });
  await app.waitFor("id:folder:学习");
  expect(app.texts()).toContain("知识库");
  expect(app.accessibility("id:wiki-search")?.label).toBe("搜索知识库");
  await openMemory(app);
  expect(app.texts()).toContain("链接到这里的笔记");
  await app.press("text:记忆评测");
  await app.waitFor("id:missing");
  expect(app.texts()).toContain("没有名为“记忆评测”的笔记");
  expect(app.texts()).toContain("agent-memory 链接到了它。可以让 bot 写这篇笔记。");
});

test("a server with no search of the text still finds notes by name, and says why beneath them at the list's margin", async () => {
  const w = world();
  w.wiki.unsearchable = "this server does not search the wiki";
  const app = await openWiki(w);
  await app.waitFor("id:folder:学习");
  await app.type("id:wiki-search", "mem");
  await app.waitFor("id:found:学习/笔记/xMemory.md");
  await app.waitFor("text:this server does not search the wiki");
  expect(top(app, "id:wiki-failed")).toBeGreaterThan(top(app, "id:found:学习/笔记/xMemory.md"));
  expect(app.layout("id:retry-wiki")?.x).toBe(20);
  delete w.wiki.unsearchable;
  await app.press("id:retry-wiki");
  await app.waitFor("id:wiki-failed", { state: "gone" });
  expect(app.shows("id:found:学习/笔记/xMemory.md")).toBe(true);
});

test("a server that begins to refuse after the notes were read says so above what is shown: a folder and the first page", async () => {
  const w = world();
  const app = await openWiki(w);
  await app.waitFor("id:folder:学习");
  w.wiki.broken = "this server has no wiki";
  await app.press("id:folder:学习");
  await app.waitFor("id:wiki-folder >> id:wiki-failed");
  expect(app.shows(`id:note:${MEMORY}`)).toBe(true);
  await app.press("id:back");
  await app.waitFor("id:wiki >> id:wiki-failed");
  expect(app.shows("id:folder:学习")).toBe(true);
});

test("a note opened before the client is there shows the loading line, fails at its limit, and reads once the client is there", async () => {
  const w = world();
  w.projectsFirstDelay = 2_000;
  const noteReads = (): number => w.wiki.reads.filter((read) => read.startsWith("/v1/wiki/note?")).length;
  w.wiki.hook = (url) =>
    url.pathname === "/v1/wiki/note"
      ? { delay: 3_600_000, body: w.wiki.details[url.searchParams.get("path") ?? ""] ?? { message: "no such note" } }
      : undefined;
  const app = await openPhone("./wiki-note-check.tsx", w, {
    width: 390,
    height: 844,
    clock: {},
    storage: { settings: JSON.stringify({ address: SERVER }) },
  });
  await app.waitFor("id:wiki-note >> id:reconnecting");
  expect(app.texts()).toContain("Reconnecting…");
  // The client is not there yet: the note was not read.
  expect(w.wiki.reads).toEqual([]);
  await app.clock?.runFor(2_000);
  await app.waitUntil(() => noteReads() === 1);
  await app.waitFor("id:wiki-note >> id:reconnecting");
  expect(app.shows("id:wiki-failed")).toBe(false);
  await app.clock?.runFor(READ_MS - 1);
  expect(app.shows("id:wiki-failed")).toBe(false);
  await app.clock?.runFor(1);
  await app.waitFor("id:wiki-failed");
  expect(app.texts()).toContain("Try again");
  delete w.wiki.hook;
  await app.press("id:retry-wiki");
  await app.waitFor("id:note-text");
  expect(app.shows("id:wiki-failed")).toBe(false);
});

test("a note the server refuses to read again says so above what is shown", async () => {
  const w = world();
  const app = await openWiki(w);
  await openMemory(app);
  await app.press("id:wiki-note-search");
  await app.waitFor("id:wiki-search");
  w.wiki.broken = "this server has no wiki";
  await app.press("id:back");
  await app.waitFor("id:wiki-note >> id:wiki-failed");
  expect(app.shows("id:linked-from")).toBe(true);
});

test("a wiki opened while the client is not there yet shows the loading line and reads once the client is there", async () => {
  const w = world();
  w.projectsFirstDelay = 2_000;
  const app = await openBots(w);
  await app.press("id:open-wiki");
  await app.waitFor("id:wiki-search");
  await app.waitFor("id:wiki >> id:reconnecting");
  expect(app.texts()).toContain("Wiki");
  expect(app.texts()).toContain("Reconnecting…");
  expect(app.shows("id:folder:学习")).toBe(false);
  // The client is not there yet: the first read was asked for and went nowhere.
  expect(w.wiki.reads).toEqual([]);
  await app.clock?.runFor(2_000);
  await app.waitFor("id:folder:学习");
  expect(app.shows("id:wiki")).toBe(true);
  expect(w.wiki.reads).toContain("/v1/wiki");
});

test("a wiki read that hangs shows the loading line, then fails at its limit with Try again, which reads it", async () => {
  const w = world();
  w.wiki.hook = (url) => (url.pathname === "/v1/wiki" ? { delay: 3_600_000, body: { notes: w.wiki.notes } } : undefined);
  const app = await openWiki(w);
  await app.waitFor("id:wiki >> id:reconnecting");
  expect(app.texts()).toContain("Reconnecting…");
  expect(app.shows("id:wiki-failed")).toBe(false);
  expect(app.shows("id:folder:学习")).toBe(false);
  await app.clock?.runFor(READ_MS - 1);
  expect(app.shows("id:wiki-failed")).toBe(false);
  await app.clock?.runFor(1);
  await app.waitFor("id:wiki-failed");
  expect(app.texts()).toContain("Try again");
  expect(app.shows("id:folder:学习")).toBe(false);
  delete w.wiki.hook;
  await app.press("id:retry-wiki");
  await app.waitFor("id:folder:学习");
  expect(app.shows("id:wiki-failed")).toBe(false);
});

test("a reconnect while the wiki page is open reads a list with no value again, without leaving the page", async () => {
  const w = world();
  let calls = 0;
  w.wiki.hook = (url) => {
    if (url.pathname !== "/v1/wiki") return undefined;
    calls += 1;
    return calls === 1 ? { delay: 3_600_000, body: { notes: w.wiki.notes } } : undefined;
  };
  const app = await openWiki(w);
  await app.waitFor("id:wiki >> id:reconnecting");
  await app.waitUntil(() => w.wiki.reads.length === 1);
  const opened = w.opened.length;
  await app.setNetworkState({ kind: "cellular" });
  await app.waitUntil(() => w.opened.length > opened);
  // The first read ends at its limit; the queued read from the reconnect then brings the notes.
  await app.clock?.runFor(READ_MS + 1_000);
  await app.waitFor("id:folder:学习");
  expect(app.shows("id:wiki-failed")).toBe(false);
  expect(w.wiki.reads.length).toBeGreaterThanOrEqual(2);
});

test("a reconnect while the wiki page is closed asks for nothing", async () => {
  const w = world();
  const app = await openWiki(w);
  await app.waitFor("id:folder:学习");
  const reads = w.wiki.reads.length;
  await app.press("id:back");
  await app.waitFor("id:open-wiki");
  const opened = w.opened.length;
  await app.setNetworkState({ kind: "cellular" });
  await app.waitUntil(() => w.opened.length > opened);
  await app.clock?.runFor(1_000);
  expect(w.wiki.reads.length).toBe(reads);
});

// The sheet and ink of each theme (desktop/themes).
const LOOK = {
  light: ["#f9f9fbff", "#1a1a1eff"],
  dark: ["#1c1c21ff", "#ededf0ff"],
  paper: ["#fbf8f2ff", "#2b2722ff"],
  "paper-dark": ["#231e19ff", "#e8e0d4ff"],
} as const;

for (const [theme, [sheet, ink]] of Object.entries(LOOK)) {
  test(`a note takes the theme's colours: ${theme}`, async () => {
    const app = await openWiki(world(), { theme });
    await openMemory(app);
    expect([app.viewStyle("id:wiki-note")?.backgroundColor, app.spanStyle("id:note-title >> text:Agent")?.color]).toEqual([sheet, ink]);
  });
}
