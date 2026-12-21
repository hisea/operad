// `nsh test`: the Wiki page (wiki-check.tsx), as the boards Wiki, WikiLinks, WikiFind, WikiSearch, WikiMissing and WikiEmpty draw it.
import { expect, open, test } from "nsh/test";

const options = { platform: "macos", width: 1280, height: 800, clock: {} } as const;

async function opened() {
  const app = await open("./wiki-check.tsx", options);
  await app.waitFor("id:note-title");
  return app;
}

const calls = async (app: Awaited<ReturnType<typeof opened>>): Promise<string> => {
  await app.press("id:ctl:count");
  return app.texts().find((line) => line.startsWith("calls")) ?? "";
};

test("the list says Wiki and the count of notes, the search field, and the tree: notes first, then folders, closed with their count", async () => {
  const app = await opened();
  expect(app.texts()).toContain("Wiki");
  expect(app.texts()).toContain("7");
  expect(app.accessibility("id:wiki-search")?.label).toBe("Search the wiki");
  expect(app.shows("id:note:README.md")).toBe(true);
  expect(app.shows("id:note:RULES.md")).toBe(true);
  expect(app.accessibility("id:folder:学习")?.expanded).toBe(false);
  // A closed folder shows how many notes are under it, and none of them.
  expect(app.texts()).toContain("4");
  expect(app.shows("id:note:学习/agent-memory.md")).toBe(false);
  const readme = app.layout("id:note:README.md");
  const folder = app.layout("id:folder:学习");
  expect((folder?.y ?? 0) > (readme?.y ?? Number.POSITIVE_INFINITY)).toBe(true);
});

test("a folder opens in place, a level in, and closes again", async () => {
  const app = await opened();
  await app.press("id:folder:学习");
  await app.waitFor("id:note:学习/agent-memory.md");
  expect(app.accessibility("id:folder:学习")?.expanded).toBe(true);
  const outer = app.layout("id:note:README.md");
  const inner = app.layout("id:note:学习/agent-memory.md");
  expect((inner?.x ?? 0) >= (outer?.x ?? 0)).toBe(true);
  expect(app.shows("id:folder:学习/笔记")).toBe(true);
  await app.press("id:folder:学习");
  await app.waitUntil(() => !app.shows("id:note:学习/agent-memory.md"));
});

test("the README at the top is shown first; a note opens with its folders and name in the bar, its title, tags and text", async () => {
  const app = await opened();
  expect(app.texts()).toContain("README");
  await app.press("id:folder:学习");
  await app.press("id:note:学习/agent-memory.md");
  await app.waitFor("text:Agent Memory：记忆系统与前沿论文");
  expect(app.accessibility("id:note:学习/agent-memory.md")?.selected).toBe(true);
  expect(app.texts()).toContain("学习");
  expect(app.texts()).toContain("学习, agent, memory, 论文");
  expect(app.accessibility("id:find-note")?.label).toBe("Find a note");
  // The heading the title came from is not shown again in the text.
  expect(app.texts().filter((line) => line === "Agent Memory：记忆系统与前沿论文").length).toBe(1);
  expect(await calls(app)).toContain("read 学习/agent-memory.md");
});

test("Linked from lists the notes that link here, with the line, a README by its folder; a press opens it", async () => {
  const app = await opened();
  await app.press("id:folder:学习");
  await app.press("id:note:学习/agent-memory.md");
  await app.waitFor("id:linked-from");
  expect(app.texts()).toContain("Linked from");
  expect(app.texts()).toContain("2");
  expect(app.texts()).toContain("claude-code");
  expect(app.texts()).toContain("学习/README");
  expect(app.texts()).toContain("主题页索引 [[agent-memory]]");
  await app.press("id:linked:学习/claude-code.md");
  await app.waitFor("text:The note claude-code.");
});

test("a [[link]] to a note opens it; one to a note nobody wrote opens the missing page, whose button goes back", async () => {
  const app = await opened();
  await app.press("id:folder:学习");
  await app.press("id:note:学习/agent-memory.md");
  await app.waitFor("id:note-text");
  await app.press("text:分层");
  await app.waitFor("text:The note claude-code.");
  await app.press("id:note:学习/agent-memory.md");
  await app.waitFor("id:note-text");
  await app.press("text:记忆评测");
  await app.waitFor("id:missing");
  expect(app.texts()).toContain("There is no note named 记忆评测");
  expect(app.texts()).toContain("agent-memory links to it. Ask a bot to write it.");
  await app.press("text:Back to agent-memory");
  await app.waitFor("id:linked-from");
});

test("⌘P opens Find a note: the names with what matched, their folders, ↵ opens the chosen one and esc closes", async () => {
  const app = await opened();
  await app.keyboard.press("cmd+p");
  await app.waitFor("id:find-dialog");
  expect(app.accessibility("id:find-dialog")?.label).toBe("Find a note");
  expect(app.texts()).toContain("↵ Open");
  expect(app.texts()).toContain("⇥ Search the text");
  expect(app.texts()).toContain("esc");
  await app.type("id:find-input", "mem");
  await app.waitFor("id:found:学习/笔记/xMemory.md");
  expect(app.texts()).toContain("学习 / 笔记");
  expect(app.accessibility("id:found:学习/agent-memory.md")?.selected).toBe(true);
  await app.keyboard.press("down");
  expect(app.accessibility("id:found:学习/笔记/xMemory.md")?.selected).toBe(true);
  await app.keyboard.press("enter");
  await app.waitFor("text:The note xMemory.");
  expect(app.shows("id:find-dialog")).toBe(false);
  await app.press("id:find-note");
  await app.waitFor("id:find-dialog");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:find-dialog"));
});

test("⇥ in Find a note searches the text: the count, each note with its piece of text and its folder; a press opens it", async () => {
  const app = await opened();
  await app.keyboard.press("cmd+p");
  await app.type("id:find-input", "top-5");
  await app.keyboard.press("tab");
  await app.waitFor("id:hit-count");
  expect(app.shows("id:find-dialog")).toBe(false);
  expect(app.texts()).toContain("3 notes");
  expect(app.shows("id:folder:学习")).toBe(false);
  expect(app.texts().some((line) => line.includes("相关内容喂给主模型"))).toBe(true);
  await app.press("id:hit:学习/claude-code.md");
  await app.waitFor("text:The note claude-code.");
  expect(app.accessibility("id:hit:学习/claude-code.md")?.selected).toBe(true);
  expect(await calls(app)).toContain("search top-5");
});

test("typing in the search field searches the text; emptying it shows the tree again", async () => {
  const app = await opened();
  await app.type("id:wiki-search", "top-5");
  await app.waitFor("text:3 notes");
  await app.clear("id:wiki-search");
  await app.waitFor("id:folder:学习");
});

test("a note gone since the list was read says there is no note named it, in the app's language", async () => {
  const app = await opened();
  await app.press("id:ctl:gone");
  await app.press("id:note:RULES.md");
  await app.waitFor("id:note-failed");
  expect(app.texts()).toContain("There is no note named RULES");
  await app.press("id:ctl:zh");
  await app.waitFor("id:note-title");
  await app.press("id:note:RULES.md");
  await app.waitFor("id:note-failed");
  expect(app.texts()).toContain("没有名为“RULES”的笔记");
});

test("an empty wiki says so, with no list", async () => {
  const app = await opened();
  await app.press("id:ctl:empty");
  await app.waitFor("id:wiki-empty");
  expect(app.texts()).toContain("The wiki is empty");
  expect(app.texts()).toContain("Notes are written by your bots. Ask one to write the first note.");
  expect(app.shows("id:wiki-list")).toBe(false);
});

test("the words are in the app's language", async () => {
  const app = await opened();
  await app.press("id:ctl:zh");
  await app.waitFor("text:知识库");
  expect(app.accessibility("id:wiki-search")?.label).toBe("搜索知识库");
  await app.press("id:folder:学习");
  await app.press("id:note:学习/agent-memory.md");
  await app.waitFor("text:链接到这里的笔记");
  await app.press("text:记忆评测");
  await app.waitFor("text:没有名为“记忆评测”的笔记");
  expect(app.texts()).toContain("agent-memory 链接到了它。可以让 bot 写这篇笔记。");
  expect(app.texts()).toContain("回到 agent-memory");
});
