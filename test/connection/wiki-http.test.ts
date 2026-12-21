/** The person reads the knowledge base (the wiki) over HTTP, through the apps' generated requests: reading only, and nothing outside its folder. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { createBot, openBotSearch, OwnSearch, WIKI_NOTE_BYTES, type MemorySearch } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { httpFixture, raw, type HttpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

const searches: MemorySearch[] = [];
const fixtures: HttpFixture[] = [];
/** The bots' search of the world being made. */
const owns: OwnSearch[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) await f.stop();
  for (const search of searches.splice(0)) search.close();
});

function file(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

async function refusal(call: Promise<unknown>): Promise<OperadApiError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof OperadApiError) return error;
    throw error;
  }
  throw new Error("the request was not refused");
}

/** A home whose wiki is a folder of the test's own, with a folder and a secret file beside it. */
async function world(options: { readonly search?: boolean } = {}) {
  const home = await tempRoot();
  const wiki = join(home, "notes-folder");
  const outside = join(home, "outside");
  file(join(home, "bots.json"), JSON.stringify({ knowledgeBase: { directory: wiki } }));
  file(join(outside, "secret.md"), "# Secret\n\nnot for the wiki\n");
  file(join(wiki, "README.md"), "Start at [[agent-memory]].\n");
  file(
    join(wiki, "学习", "agent-memory.md"),
    "---\ntags: [学习, agent]\n---\n# Agent Memory\n\nSee [[claude-code]] and [[记忆评测]].\nTop-5 recall is enough.\n",
  );
  file(join(wiki, "学习", "claude-code.md"), "Claude Code keeps [[agent-memory|memory]] in files.\n");
  file(join(wiki, ".hidden", "inside.md"), "# Hidden\n");
  const f = await httpFixture({
    home,
    ...(options.search === false
      ? {}
      : {
          search: (store) => {
            const search = openBotSearch(store, home, { file: join(home, "search.sqlite") });
            searches.push(search);
            const own = new OwnSearch(search, store);
            owns.push(own);
            return own;
          },
        }),
  });
  fixtures.push(f);
  const own = owns.pop();
  return { f, home, wiki, outside, own };
}

describe("the wiki over HTTP", () => {
  test("lists every note by its path and name, hidden folders left out", async () => {
    const w = await world();
    const listed = await w.f.api.listWikiNotes();
    expect(listed.notes).toEqual([
      { path: "README.md", name: "README" },
      { path: "学习/agent-memory.md", name: "agent-memory" },
      { path: "学习/claude-code.md", name: "claude-code" },
    ]);
  });

  test("a wiki folder that is not there yet has no notes", async () => {
    const home = await tempRoot();
    file(join(home, "bots.json"), JSON.stringify({ knowledgeBase: { directory: join(home, "none-yet") } }));
    const f = await httpFixture({ home });
    fixtures.push(f);
    expect((await f.api.listWikiNotes()).notes).toEqual([]);
  });

  test("reads one note: its title from the first heading, its tags, its text after the frontmatter, its links and the notes that link to it", async () => {
    const w = await world();
    const note = await w.f.api.readWikiNote({ path: "学习/agent-memory.md" });
    expect(note.title).toBe("Agent Memory");
    expect(note.name).toBe("agent-memory");
    expect(note.tags).toEqual(["学习", "agent"]);
    expect(note.text).toBe("# Agent Memory\n\nSee [[claude-code]] and [[记忆评测]].\nTop-5 recall is enough.\n");
    expect(note.links).toEqual([
      { target: "claude-code", kind: "wikilink", path: "学习/claude-code.md" },
      { target: "记忆评测", kind: "wikilink" },
    ]);
    expect(note.linkedFrom.map((back) => [back.path, back.name, back.title])).toEqual([
      ["README.md", "README", "README"],
      ["学习/claude-code.md", "claude-code", "claude-code"],
    ]);
    expect(note.linkedFrom[1]?.excerpt).toBe("Claude Code keeps [[agent-memory|memory]] in files.");
  });

  test("a note larger than the limit is refused as too large to show; one at the limit is read", async () => {
    const w = await world();
    file(join(w.wiki, "big.md"), "a".repeat(WIKI_NOTE_BYTES + 1));
    file(join(w.wiki, "full.md"), "b".repeat(WIKI_NOTE_BYTES));
    const refused = await refusal(w.f.api.readWikiNote({ path: "big.md" }));
    expect(refused.status).toBe(400);
    expect(refused.message).toBe('the note "big.md" is too large to show');
    expect((await w.f.api.readWikiNote({ path: "full.md" })).text).toHaveLength(WIKI_NOTE_BYTES);
  });

  test("a note with no heading is titled by its file name", async () => {
    const w = await world();
    expect((await w.f.api.readWikiNote({ path: "学习/claude-code.md" })).title).toBe("claude-code");
  });

  test("a note that is not there is 404, and says there is no note named it", async () => {
    const w = await world();
    const refused = await refusal(w.f.api.readWikiNote({ path: "学习/记忆评测.md" }));
    expect(refused.status).toBe(404);
    expect(refused.message).toBe("There is no note named 记忆评测");
  });

  test("a path with .. is refused, even one that would come back inside", async () => {
    const w = await world();
    for (const path of ["../outside/secret.md", "学习/../../outside/secret.md", "学习/../README.md", "./README.md"]) {
      const refused = await refusal(w.f.api.readWikiNote({ path }));
      expect(refused.status).toBe(400);
      expect(refused.message).not.toContain("not for the wiki");
    }
    // Written escaped in the query, it is the same path.
    const response = await raw(w.f, "GET", "/v1/wiki/note?path=%2E%2E%2Foutside%2Fsecret.md", w.f.token);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("not for the wiki");
  });

  test("an absolute path, a hidden part and a file that is not a note are refused", async () => {
    const w = await world();
    file(join(w.wiki, "picture.png"), "png");
    for (const path of [join(w.outside, "secret.md"), ".hidden/inside.md", "picture.png", "学习\\agent-memory.md"]) {
      expect((await refusal(w.f.api.readWikiNote({ path }))).status).toBe(400);
    }
  });

  test("a symbolic link to a file outside is not listed and cannot be read", async () => {
    const w = await world();
    symlinkSync(join(w.outside, "secret.md"), join(w.wiki, "secret.md"));
    expect((await w.f.api.listWikiNotes()).notes.map((note) => note.path)).not.toContain("secret.md");
    const refused = await refusal(w.f.api.readWikiNote({ path: "secret.md" }));
    expect(refused.status).toBe(400);
    expect(refused.message).not.toContain("not for the wiki");
    expect((await w.f.api.findWikiNotes({ q: "secret" })).notes).toEqual([]);
  });

  test("a symbolic link to a folder outside is not listed and nothing under it can be read", async () => {
    const w = await world();
    symlinkSync(w.outside, join(w.wiki, "linked"));
    expect((await w.f.api.listWikiNotes()).notes.map((note) => note.path)).not.toContain("linked/secret.md");
    expect((await refusal(w.f.api.readWikiNote({ path: "linked/secret.md" }))).status).toBe(400);
    expect((await w.f.api.searchWiki({ q: "wiki" })).notes.map((note) => note.path)).toEqual([]);
  });

  test("a link that leads out of the wiki leads nowhere", async () => {
    const w = await world();
    file(join(w.wiki, "out.md"), "See [the secret](../outside/secret.md) and [[../outside/secret]].\n");
    // A note inside the wiki at the path the link names below its folder is not where it leads.
    file(join(w.wiki, "outside", "secret.md"), "# Inside\n");
    const note = await w.f.api.readWikiNote({ path: "out.md" });
    expect(note.links).toEqual([
      { target: "../outside/secret.md", kind: "markdown" },
      { target: "../outside/secret", kind: "wikilink" },
    ]);
  });

  test("finds a note by its name as the old finder did, with the matched characters of the name", async () => {
    const w = await world();
    const found = await w.f.api.findWikiNotes({ q: "mem" });
    expect(found.notes.map((note) => note.path)).toEqual(["学习/agent-memory.md"]);
    const [first] = found.notes;
    expect(first?.marks.map((at) => first.name[at]).join("")).toBe("mem");
    // A part may match the folder, and every part must match.
    expect((await w.f.api.findWikiNotes({ q: "学习 code" })).notes.map((note) => note.name)).toEqual(["claude-code"]);
    expect((await w.f.api.findWikiNotes({ q: "code zzz" })).notes).toEqual([]);
  });

  test("searches the text with the bots' index, the wiki only", async () => {
    const w = await world();
    // A bot's own memory note and its chat with the same word are not the wiki's.
    const ada = createBot({ store: w.f.store, home: w.home }, { name: "ada", agent: "fake" });
    file(join(ada.ownFolder, "memory", "topics", "recall.md"), "# Recall\n\nAda's own recall notes.\n");
    w.f.store.put("chat", "C-ada", { parent: `bot:${ada.id}`, cwd: ada.ownFolder, title: "Talk" }, "test");
    w.f.store.append([
      {
        kind: "chat.message",
        object: { type: "chat", id: "C-ada" },
        cause: "test",
        payload: {
          id: "m-1",
          role: "user",
          text: "total recall in a chat",
          from: { via: "cli", id: "person" },
          attachments: [],
          source: { kind: "cli", ref: null },
        },
      },
    ]);
    // The search itself finds the wiki's note only: a chat has no path, so the HTTP answer alone would not show one.
    expect((await w.own?.findInWiki("recall"))?.map((hit) => hit.id)).toEqual(["wiki:学习/agent-memory.md"]);
    const found = await w.f.api.searchWiki({ q: "recall" });
    expect(found.notes.map((note) => [note.path, note.name, note.title])).toEqual([["学习/agent-memory.md", "agent-memory", "Agent Memory"]]);
    expect(found.notes[0]?.snippet).toContain("Top-5 recall");
    expect((await refusal(w.f.api.searchWiki({ q: "   " }))).status).toBe(400);
  });

  test("a server without the bots' search still lists and reads, and says it cannot search", async () => {
    const w = await world({ search: false });
    expect((await w.f.api.readWikiNote({ path: "README.md" })).linkedFrom).toEqual([]);
    expect((await refusal(w.f.api.searchWiki({ q: "recall" }))).status).toBe(409);
  });
});
