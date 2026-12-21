/** The knowledge base a bot has: a person's git repository of notes that it reads, searches and adds to the inbox of, and nothing else. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { match } from "../../src/agents/index.ts";
import {
  botAccessProfile,
  createBot,
  createSessionToken,
  openBotSearch,
  OwnSearch,
  readKnowledgeBase,
  type Bot,
  type MemorySearch,
} from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { fixture, ok, refused, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

let open: Fixture | undefined;
const searches: MemorySearch[] = [];

afterEach(async () => {
  for (const search of searches.splice(0)) search.close();
  await open?.stop();
  open = undefined;
});

/** Every file under a folder, `.git` too, with its text and when it was last written. */
function snapshot(folder: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    found[relative(folder, path)] = `${statSync(path).mtimeMs} ${readFileSync(path, "base64")}`;
  }
  return found;
}

function file(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function git(folder: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", folder, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
  if (!run.success) throw new Error(run.stderr.toString());
  return run.stdout.toString();
}

interface World {
  readonly f: Fixture;
  readonly home: string;
  readonly wiki: string;
  readonly ada: Bot;
  readonly token: string;
}

/** A home whose settings name a person's git repository of notes, committed. */
async function world(inbox?: string): Promise<World> {
  const f = await fixture({
    ownSearch: (store, root) => {
      const search = openBotSearch(store, join(root, "home"), { file: join(root, "search.sqlite") });
      searches.push(search);
      return new OwnSearch(search, store);
    },
  });
  open = f;
  const home = join(f.root, "home");
  const wiki = join(f.root, "my-wiki");
  file(join(wiki, "notes", "tea.md"), "# Tea\n\nOolong brews cooler. See [[water]].\n");
  file(join(wiki, "notes", "water.md"), "# Water\n\nSoft water suits tea.\n");
  git(wiki, "init", "--quiet");
  git(wiki, "add", "-A");
  git(wiki, "commit", "--quiet", "-m", "notes");
  file(join(home, "bots.json"), JSON.stringify({ knowledgeBase: { directory: wiki, ...(inbox === undefined ? {} : { inbox }) } }));
  const ada = createBot({ store: f.store, home }, { name: "ada", agent: "fake" });
  const token = createSessionToken(f.store, { session: "bot:ada", projects: [], bot: "ada" }).token;
  return { f, home, wiki, ada, token };
}

describe("the knowledge base of a bot", () => {
  test("is searched and read where the settings put it, with a note's links and backlinks", async () => {
    const { f, home, token } = await world();
    const found = await ok(f, "search_memory", { query: "oolong", scope: "wiki" }, token);
    expect((found.hits as { id: string }[]).map((hit) => hit.id)).toEqual(["wiki:notes/tea.md"]);
    const tea = await ok(f, "read_memory_result", { id: "wiki:notes/tea.md" }, token);
    expect(tea.links).toEqual([{ target: "water", id: "wiki:notes/water.md" }]);
    const water = await ok(f, "read_memory_result", { id: "wiki:notes/water.md" }, token);
    expect(water.backlinks).toMatchObject([{ id: "wiki:notes/tea.md", title: "Tea", line: 3 }]);
    // Nothing was made at the default place.
    expect(existsSync(join(home, "wiki"))).toBe(false);
  });

  test("takes a new note in its inbox, never over another, and leaves the rest of the repository as it was", async () => {
    const { f, wiki, token } = await world();
    const before = snapshot(wiki);
    await ok(f, "search_memory", { query: "tea" }, token);
    const first = await ok(f, "add_knowledge_note", { title: "Green: tea/notes", content: "Brew at 80." }, token);
    const second = await ok(f, "add_knowledge_note", { title: "Green: tea/notes", content: "Another." }, token);
    expect(first).toEqual({ added: "Inbox/Green tea notes.md", id: "wiki:Inbox/Green tea notes.md" });
    expect(second.added).toBe("Inbox/Green tea notes 2.md");
    expect(readFileSync(join(wiki, "Inbox", "Green tea notes.md"), "utf8")).toBe("Brew at 80.\n");
    expect(String((await ok(f, "read_memory_result", { id: second.id }, token)).text)).toContain("Another.");
    const after = snapshot(wiki);
    delete after["Inbox/Green tea notes.md"];
    delete after["Inbox/Green tea notes 2.md"];
    expect(after).toEqual(before);
    expect(git(wiki, "status", "--porcelain")).toBe("?? Inbox/\n");
    expect(git(wiki, "rev-list", "--count", "HEAD")).toBe("1\n");
  });

  test("uses the inbox the settings name, and refuses a title that cannot name a file", async () => {
    const { f, wiki, token } = await world("from/bots");
    const added = await ok(f, "add_knowledge_note", { title: "../../escape", content: "x" }, token);
    expect(added.added).toBe("from/bots/escape.md");
    expect(existsSync(join(wiki, "from", "bots", "escape.md"))).toBe(true);
    expect(await refused(f, "add_knowledge_note", { title: "..", content: "x" }, token)).toContain("title");
  });

  test("refuses an inbox that is a link leading out of the knowledge base", async () => {
    const { f, wiki, token } = await world();
    const outside = join(f.root, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(wiki, "Inbox"));
    expect(await refused(f, "add_knowledge_note", { title: "x", content: "x" }, token)).toContain("symbolic link");
    expect(readdirSync(outside)).toEqual([]);
  });

  test("is read but not written by a bot's file tools and commands, at every level", async () => {
    const { f, home, wiki, ada } = await world();
    const linked = join(f.root, "linked-wiki");
    symlinkSync(wiki, linked);
    writeFileSync(join(home, "bots.json"), JSON.stringify({ knowledgeBase: { directory: linked } }));
    for (const access of ["plan", "edits", "full"] as const) {
      for (const background of [false, true]) {
        const profile = botAccessProfile({ ...ada, access }, background, home);
        const judged = (tool: string, input: Record<string, unknown>) => match(profile, { tool, input, cwd: ada.folder });
        for (const root of [linked, wiki]) {
          for (const path of [join(root, "notes", "tea.md"), join(root, "new.md"), join(root, "Inbox", "n.md")]) {
            expect(judged("write", { path })).toMatchObject({ allow: false });
            expect(judged("write", { path }).ask).toBeUndefined();
            expect(judged("bash", { command: `echo x > ${path}` })).toMatchObject({ allow: false });
          }
          expect(judged("read", { path: join(root, "notes", "tea.md") })).toEqual({ allow: true });
        }
      }
    }
  });

  test("stays where it was while bots.json is broken", async () => {
    const { home, wiki } = await world();
    expect(readKnowledgeBase(home).directory).toBe(wiki);
    writeFileSync(join(home, "bots.json"), "{ not json");
    expect(readKnowledgeBase(home).directory).toBe(wiki);
    writeFileSync(join(home, "bots.json"), "{}");
    expect(readKnowledgeBase(home).directory).toBe(join(home, "wiki"));
  });
});
