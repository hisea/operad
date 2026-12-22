/** A bot's own search, and the paths and answers of its proposals: nothing past its folder, nothing written before the person says so. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeAdapter } from "../../src/agents/index.ts";
import { openChats } from "../../src/chats/index.ts";
import { openStore, type Store } from "../../src/store/index.ts";
import {
  answerProposalWith,
  saveBot,
  expireProposals,
  finishProposal,
  getProposal,
  openBotSearch,
  OwnSearch,
  pendingProposalOf,
  proposalQuestionText,
  proposeMemoryChange,
  proposeSkillChange,
  recoverProposals,
  type Bot,
  type MemorySearch,
  memoryBackupsOf,
  memoryVersion,
  readMemoryFile,
  writeOwnMemory,
} from "../../src/bots/index.ts";

const roots: string[] = [];
const stores: Store[] = [];
const searches: MemorySearch[] = [];

afterAll(() => {
  for (const search of searches.splice(0)) search.close();
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function rig() {
  const root = mkdtempSync(join(tmpdir(), "bots-own-"));
  roots.push(root);
  const home = join(root, "home");
  const store = openStore({ path: join(root, "store.sqlite") });
  stores.push(store);
  const ada = saveBot({ store, home }, { name: "ada", agent: "pi" });
  const bob = saveBot({ store, home }, { name: "bob", agent: "pi" });
  return { root, home, store, ada, bob };
}

function openSearch(store: Store, home: string, root: string): OwnSearch {
  const search = openBotSearch(store, home, { file: join(root, "search.sqlite") });
  searches.push(search);
  return new OwnSearch(search, store);
}

function note(bot: Bot, name: string, text: string): void {
  mkdirSync(join(bot.ownFolder, "memory", "topics"), { recursive: true });
  writeFileSync(join(bot.ownFolder, "memory", "topics", name), text);
}

describe("a bot's search", () => {
  test("finds its own notes and none of another bot's", async () => {
    const { store, home, root, ada, bob } = rig();
    note(ada, "tea.md", "# Tea\n\nAda likes oolong tea.\n");
    note(bob, "tea.md", "# Tea\n\nBob likes oolong tea too.\n");
    const own = openSearch(store, home, root);
    const hits = await own.find(ada, { text: "oolong" });
    expect(hits.map((hit) => hit.scope)).toEqual(["memory"]);
    expect(hits[0]?.snippet).toContain("Ada");
    expect(hits.every((hit) => !hit.snippet.includes("Bob"))).toBe(true);
  });

  test("finds a dormant topic, which is in memory/.dormant, and reads it; other hidden folders stay out", async () => {
    const { store, home, root, ada } = rig();
    mkdirSync(join(ada.ownFolder, "memory", ".dormant"), { recursive: true });
    writeFileSync(join(ada.ownFolder, "memory", ".dormant", "kites.md"), "# Kites\n\nAda once flew a quetzal kite.\n");
    mkdirSync(join(ada.ownFolder, "memory", ".hidden"), { recursive: true });
    writeFileSync(join(ada.ownFolder, "memory", ".hidden", "other.md"), "# Other\n\nquetzal hidden note\n");
    const own = openSearch(store, home, root);
    const hits = await own.find(ada, { text: "quetzal" });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.snippet).toContain("kite");
    const read = own.read(ada, { id: hits[0]?.id ?? "" });
    expect(JSON.stringify(read)).toContain("Ada once flew a quetzal kite.");
  });

  test("reads a result of its own and of the wiki, and refuses the id of another bot's note", async () => {
    const { store, home, root, ada, bob } = rig();
    note(ada, "tea.md", "# Tea\n\nAda likes oolong tea.\n");
    note(bob, "coffee.md", "# Coffee\n\nBob likes espresso.\n");
    mkdirSync(join(home, "wiki"), { recursive: true });
    writeFileSync(join(home, "wiki", "shared.md"), "# Shared\n\nzebrafish facts\n");
    const own = openSearch(store, home, root);
    const [mine] = await own.find(ada, { text: "oolong" });
    expect(own.read(ada, { id: mine?.id ?? "" }).text).toContain("oolong");
    expect(own.read(ada, { id: "wiki:shared.md" }).text).toContain("zebrafish");
    const other = await own.find(bob, { text: "espresso" });
    expect(() => own.read(ada, { id: other[0]?.id ?? "" })).toThrow("no document");
  });

  test("reads a long note in cut pieces that follow each other with nothing lost or repeated, and reads a range", async () => {
    const { store, home, root, ada } = rig();
    const lines = Array.from({ length: 400 }, (_, index) => `line ${String(index + 1).padStart(4, "0")} ${"x".repeat(90)}`);
    note(ada, "long.md", `${lines.join("\n")}\n`);
    const own = openSearch(store, home, root);
    const [hit] = await own.find(ada, { text: "xxxxxxxxxx" });
    const id = hit?.id ?? "";
    const pieces: string[] = [];
    let from = 1;
    for (let guard = 0; guard < 20; guard += 1) {
      const piece = own.read(ada, { id, from });
      expect(piece.from).toBe(from);
      pieces.push(piece.text);
      if (piece.next === undefined) {
        expect(piece.to).toBe(piece.total);
        break;
      }
      expect(piece.next).toBe(piece.to + 1);
      from = piece.next;
    }
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join("\n").split("\n")).toEqual([...lines, ""]);
    const range = own.read(ada, { id, from: 10, to: 12 });
    expect(range.text.split("\n")).toEqual(lines.slice(9, 12));
    expect(range.next).toBeUndefined();
  });

  test("finds its own past chats, opened and written through the chats module, and not another bot's", async () => {
    const { store, home, root, ada, bob } = rig();
    // Both work in the shared folder: a chat belongs to its bot, not to the folder it ran in.
    expect(ada.folder).toBe(bob.folder);
    const search = openSearch(store, home, root);
    const chats = openChats({ store, adapters: [new FakeAdapter("fake")] });
    chats.open({ id: "bot-ada", agent: "fake", folder: ada.folder });
    chats.open({ id: "bot-bob", agent: "fake", folder: bob.folder });
    await chats.post("bot-ada", { text: "we talked about marmalade" });
    await chats.post("bot-bob", { text: "we talked about marmalade too" });
    chats.note("bot-ada", "a line of the server about quince");
    const hits = await search.find(ada, { text: "marmalade" });
    expect(hits.map((hit) => hit.id)).toEqual(["chat:bot-ada"]);
    expect(hits[0]?.snippet).toContain("marmalade");
    // A note is not something said.
    expect(await search.find(ada, { text: "quince", scope: "chats" })).toEqual([]);
  });

  test("does not index a memory folder that is a link leading out of the bot's folder", async () => {
    const { store, home, root, ada, bob } = rig();
    note(bob, "secret.md", "# Secret\n\nBob keeps pomegranate here.\n");
    rmSync(join(ada.ownFolder, "memory"), { recursive: true, force: true });
    symlinkSync(join(bob.ownFolder, "memory"), join(ada.ownFolder, "memory"));
    const own = openSearch(store, home, root);
    expect(await own.find(ada, { text: "pomegranate" })).toEqual([]);
  });

  test("does not index a note that is a link", async () => {
    const { store, home, root, ada } = rig();
    const outside = join(root, "outside.md");
    writeFileSync(outside, "# Outside\n\nquince outside the folder\n");
    mkdirSync(join(ada.ownFolder, "memory", "topics"), { recursive: true });
    symlinkSync(outside, join(ada.ownFolder, "memory", "topics", "link.md"));
    const own = openSearch(store, home, root);
    expect(await own.find(ada, { text: "quince" })).toEqual([]);
  });
});

describe("a topic outside the bot's memory is refused by every entry that reads or writes one by its path", () => {
  test.each<[string, (outside: string, memory: string) => string, string]>([
    ["by `..`", () => "topics/../../../../outside.md", "leaves the bot folder"],
    ["by an absolute path", (outside) => outside, "must be relative"],
    ["by a link", (outside, memory) => (symlinkSync(outside, join(memory, "topics", "l.md")), "topics/l.md"), "symbolic link"],
  ])("%s", (_, pathTo, why) => {
    const { root, home, store, ada } = rig();
    const outside = join(root, "outside.md");
    writeFileSync(outside, "outside");
    mkdirSync(join(ada.ownFolder, "memory", "topics"), { recursive: true });
    const path = pathTo(outside, join(ada.ownFolder, "memory"));
    const version = memoryVersion("outside");
    for (const entry of [
      () => readMemoryFile(home, ada, path),
      () => writeOwnMemory(home, ada, { op: "add", path, text: "x" }, { version }),
      // The person's restore of a backup writes any file of the memory folder, and no other.
      () => writeOwnMemory(home, ada, { op: "restore", path, backup: "any" }, { version, anyFile: true }),
      () => memoryBackupsOf(home, ada, path),
      () => proposeMemoryChange(store, ada.id, [{ path, content: "x" }]),
    ]) {
      expect(entry).toThrow(why);
    }
    expect(readFileSync(outside, "utf8")).toBe("outside");
  });
});

describe("the paths of a proposal stay inside the bot's folder", () => {
  test("a note written through a link that leads out is refused when proposed", () => {
    const { root, store, ada } = rig();
    const outside = join(root, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(ada.ownFolder, "memory", "out"));
    expect(() => proposeMemoryChange(store, ada.id, [{ path: "out/x.md", content: "x" }])).toThrow("symbolic link");
    expect(existsSync(join(outside, "x.md"))).toBe(false);
  });

  test("a file that is itself a link is refused, and so is a skill folder that is a link", () => {
    const { root, store, ada } = rig();
    const outside = join(root, "outside.md");
    writeFileSync(outside, "outside");
    symlinkSync(outside, join(ada.ownFolder, "memory", "topics", "l.md"));
    expect(() => proposeMemoryChange(store, ada.id, [{ path: "topics/l.md", content: "x" }])).toThrow("symbolic link");
    // A link to a file inside the folder is a link too: the proposal would replace it, not write what it names.
    writeFileSync(join(ada.ownFolder, "memory", "topics", "real.md"), "real");
    symlinkSync(join(ada.ownFolder, "memory", "topics", "real.md"), join(ada.ownFolder, "memory", "topics", "inside.md"));
    expect(() => proposeMemoryChange(store, ada.id, [{ path: "topics/inside.md", content: "x" }])).toThrow("symbolic link");
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(ada.ownFolder, "skills", "pdf"));
    expect(() => proposeSkillChange(store, ada.id, "pdf", { "SKILL.md": "# pdf" })).toThrow("symbolic link");
    expect(readFileSync(outside, "utf8")).toBe("outside");
  });

  test("a memory folder that is a link to another bot's is refused", () => {
    const { store, ada, bob } = rig();
    rmSync(join(ada.ownFolder, "memory"), { recursive: true, force: true });
    symlinkSync(join(bob.ownFolder, "memory"), join(ada.ownFolder, "memory"));
    expect(() => proposeMemoryChange(store, ada.id, [{ path: "topics/x.md", content: "x" }])).toThrow("leaves the bot folder");
  });

  test("a link made after the proposal and before the answer stops the write", () => {
    const { root, store, ada } = rig();
    const proposal = proposeMemoryChange(store, ada.id, [{ path: "out/x.md", content: "x" }], { chat: "bot-ada" });
    const outside = join(root, "outside");
    mkdirSync(outside);
    rmSync(join(ada.ownFolder, "memory", "out"), { recursive: true, force: true });
    symlinkSync(outside, join(ada.ownFolder, "memory", "out"));
    expect(answerProposalWith(store, proposal, true, [])).toBe(true);
    const finished = finishProposal(store, proposal.id);
    expect(finished.outcome).toBe("out-of-date");
    expect(existsSync(join(outside, "x.md"))).toBe(false);
  });
});

describe("the answer to a proposal", () => {
  test("approving stores the answer first and writes on finishing; nothing is written before", () => {
    const { store, ada } = rig();
    const proposal = proposeMemoryChange(store, ada.id, [{ path: "topics/tea.md", content: "oolong" }], { chat: "bot-ada" });
    const file = join(ada.ownFolder, "memory", "topics", "tea.md");
    expect(pendingProposalOf(store, "bot-ada", proposal.id)?.id).toBe(proposal.id);
    expect(pendingProposalOf(store, "bot-other", proposal.id)).toBeUndefined();
    expect(answerProposalWith(store, proposal, true, [])).toBe(true);
    expect(getProposal(store, proposal.id).state).toBe("approved");
    expect(existsSync(file)).toBe(false);
    expect(pendingProposalOf(store, "bot-ada", proposal.id)).toBeUndefined();
    expect(finishProposal(store, proposal.id).outcome).toBe("applied");
    expect(readFileSync(file, "utf8")).toBe("oolong");
    expect(getProposal(store, proposal.id).state).toBe("applied");
  });

  test("declining writes nothing and a second answer is not taken", () => {
    const { store, ada } = rig();
    const proposal = proposeMemoryChange(store, ada.id, [{ path: "topics/tea.md", content: "oolong" }], { chat: "bot-ada" });
    expect(answerProposalWith(store, proposal, false, [])).toBe(true);
    expect(answerProposalWith(store, proposal, true, [])).toBe(false);
    expect(getProposal(store, proposal.id).state).toBe("rejected");
    expect(existsSync(join(ada.ownFolder, "memory", "topics", "tea.md"))).toBe(false);
  });

  test("a file changed since the proposal is said to be out of date and is not overwritten", () => {
    const { store, ada } = rig();
    note(ada, "tea.md", "old\n");
    const proposal = proposeMemoryChange(store, ada.id, [{ path: "topics/tea.md", content: "new\n" }], { chat: "bot-ada" });
    note(ada, "tea.md", "edited in the meantime\n");
    answerProposalWith(store, proposal, true, []);
    expect(finishProposal(store, proposal.id).outcome).toBe("out-of-date");
    expect(readFileSync(join(ada.ownFolder, "memory", "topics", "tea.md"), "utf8")).toBe("edited in the meantime\n");
    expect(getProposal(store, proposal.id).state).toBe("out-of-date");
  });

  test("a server killed after the answer writes it when it starts again, and leaves a waiting one waiting", () => {
    const { store, ada } = rig();
    const approved = proposeMemoryChange(store, ada.id, [{ path: "topics/a.md", content: "a" }], { chat: "bot-ada" });
    const waiting = proposeMemoryChange(store, ada.id, [{ path: "topics/b.md", content: "b" }], { chat: "bot-ada" });
    answerProposalWith(store, approved, true, []);
    expect(recoverProposals(store).map((item) => item.proposal.id)).toEqual([approved.id]);
    expect(readFileSync(join(ada.ownFolder, "memory", "topics", "a.md"), "utf8")).toBe("a");
    expect(getProposal(store, waiting.id).state).toBe("pending");
    expect(existsSync(join(ada.ownFolder, "memory", "topics", "b.md"))).toBe(false);
  });
});

describe("a start ends what waited", () => {
  test("every pending proposal expires, one made with no chat too, and an answered one is left", () => {
    const { store, ada } = rig();
    const inChat = proposeMemoryChange(store, ada.id, [{ path: "topics/a.md", content: "a" }], { chat: "bot-ada" });
    const noChat = proposeMemoryChange(store, ada.id, [{ path: "topics/b.md", content: "b" }]);
    const answered = proposeMemoryChange(store, ada.id, [{ path: "topics/c.md", content: "c" }], { chat: "bot-ada" });
    answerProposalWith(store, answered, false, []);
    expect(expireProposals(store).map((proposal) => proposal.id).sort()).toEqual([inChat.id, noChat.id].sort());
    expect(getProposal(store, inChat.id).state).toBe("expired");
    expect(getProposal(store, noChat.id).state).toBe("expired");
    expect(getProposal(store, answered.id).state).toBe("rejected");
    expect(existsSync(join(ada.ownFolder, "memory", "topics", "b.md"))).toBe(false);
  });
});

describe("the question about a proposal", () => {
  test("shows what changes, the reason and the changed lines, and counts what it cuts", () => {
    const { store, ada } = rig();
    note(ada, "tea.md", "# Tea\nkeep\nold line\nkeep too\n");
    note(ada, "gone.md", "removed body line\n");
    const long = Array.from({ length: 50 }, (_, index) => `line ${index}`).join("\n");
    const proposal = proposeMemoryChange(
      store,
      ada.id,
      [
        { path: "topics/tea.md", content: "# Tea\nkeep\nnew line\nkeep too\n" },
        { path: "topics/long.md", content: long },
        { path: "topics/gone.md", content: null },
      ],
      { chat: "bot-ada" },
    );
    const text = proposalQuestionText(proposal, "to remember", "Ada Lovelace");
    expect(text).toContain("Change 3 memory files of Ada Lovelace?");
    expect(text).toContain("to remember");
    expect(text).toContain("topics/tea.md\n- old line\n+ new line");
    expect(text).toContain("topics/long.md");
    expect(text).toContain("+ (10 more lines)");
    expect(text).toContain("topics/gone.md\n- removed body line");
    expect(text).not.toContain("keep too");
  });
});
