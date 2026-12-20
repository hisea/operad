import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type Store } from "../../src/store/index.ts";
import {
  botSkillDirectories,
  createBot,
  getProposal,
  listProposals,
  pendingProposals,
  proposeMemoryChange,
  proposeMemoryFile,
  proposeSkillChange,
  rejectProposal,
  reviewProposal,
  approveProposal,
  type Bot,
} from "../../src/bots/index.ts";

const roots: string[] = [];
const stores: Store[] = [];

afterAll(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Rig {
  readonly root: string;
  readonly home: string;
  readonly store: Store;
  readonly bot: Bot;
}

function rig(): Rig {
  const root = mkdtempSync(join(tmpdir(), "bots-proposals-"));
  roots.push(root);
  const home = join(root, "home");
  const store = openStore({ path: join(root, "store.sqlite") });
  stores.push(store);
  const bot = createBot({ store, home }, { name: "default", agent: "pi" });
  return { root, home, store, bot };
}

function memoryPath(bot: Bot, path: string): string {
  return join(bot.ownFolder, "memory", path);
}

describe("memory changes only through a proposal a person accepts", () => {
  test("proposing writes nothing; approving writes the file and leaves pending", () => {
    const r = rig();
    const path = memoryPath(r.bot, "topics/tea.md");
    const proposal = proposeMemoryFile(
      r.store,
      r.bot.id,
      "topics/tea.md",
      "# Tea\n\nBrew at 80 degrees.\n",
      { clock: () => 500, chat: "C-1" },
    );
    expect(proposal).toMatchObject({
      bot: "default",
      kind: "memory",
      state: "pending",
      createdAt: 500,
    });
    expect(proposal.changes).toEqual([
      { path: "topics/tea.md", before: null, after: "# Tea\n\nBrew at 80 degrees.\n" },
    ]);
    expect(existsSync(path)).toBe(false);
    expect(pendingProposals(r.store, r.bot.id).map((item) => item.id)).toEqual([proposal.id]);

    const applied = approveProposal(r.store, proposal.id, { clock: () => 600 });
    expect(applied.state).toBe("applied");
    expect(applied.decidedAt).toBe(600);
    expect(readFileSync(path, "utf8")).toBe("# Tea\n\nBrew at 80 degrees.\n");
    expect(pendingProposals(r.store, r.bot.id)).toEqual([]);
    expect(getProposal(r.store, proposal.id).state).toBe("applied");
    expect(() => approveProposal(r.store, proposal.id)).toThrow("already applied");
  });

  test("rejecting leaves the file as it was, and a later approval is refused", () => {
    const r = rig();
    const path = memoryPath(r.bot, "index.md");
    writeFileSync(path, "ORIGINAL\n");
    const proposal = proposeMemoryFile(r.store, r.bot.id, "index.md", "CHANGED\n");
    expect(proposal.changes[0]?.before).toBe("ORIGINAL\n");
    const rejected = rejectProposal(r.store, proposal.id, { clock: () => 700 });
    expect(rejected.state).toBe("rejected");
    expect(rejected.decidedAt).toBe(700);
    expect(readFileSync(path, "utf8")).toBe("ORIGINAL\n");
    expect(() => approveProposal(r.store, proposal.id)).toThrow("already rejected");
    expect(listProposals(r.store, { state: "rejected" }).map((item) => item.id)).toEqual([
      proposal.id,
    ]);
  });

  test("one proposal changes several files including removing one", () => {
    const r = rig();
    const oldPath = memoryPath(r.bot, "topics/old.md");
    mkdirSync(join(oldPath, ".."), { recursive: true });
    writeFileSync(oldPath, "OLD\n");
    const proposal = proposeMemoryChange(r.store, r.bot.id, [
      { path: "topics/new.md", content: "NEW\n" },
      { path: "topics/old.md", content: null },
      { path: "topics/new.md", content: "NEW\n" },
    ].slice(0, 2));
    expect(proposal.changes).toHaveLength(2);
    approveProposal(r.store, proposal.id);
    expect(readFileSync(memoryPath(r.bot, "topics/new.md"), "utf8")).toBe("NEW\n");
    expect(existsSync(oldPath)).toBe(false);
  });

  test("a path outside the memory directory is refused and writes nothing", () => {
    const r = rig();
    expect(() =>
      proposeMemoryChange(r.store, r.bot.id, [{ path: "../profile.md", content: "x" }]),
    ).toThrow("leaves");
    expect(() =>
      proposeMemoryChange(r.store, r.bot.id, [{ path: "/tmp/escape.md", content: "x" }]),
    ).toThrow("relative");
    const proposal = proposeMemoryChange(r.store, r.bot.id, [
      { path: "topics/ok.md", content: "ok\n" },
      { path: "../escape.md", content: "bad\n" },
    ].slice(0, 1));
    expect(proposal.changes[0]?.path).toBe("topics/ok.md");
    expect(() =>
      proposeMemoryChange(r.store, r.bot.id, [{ path: "topics/gone.md", content: null }]),
    ).toThrow("cannot be removed");
  });

  test("proposal review shows before and after without touching the file", () => {
    const r = rig();
    const path = memoryPath(r.bot, "index.md");
    writeFileSync(path, "OLD_TEXT\n");
    const proposal = proposeMemoryFile(r.store, r.bot.id, "index.md", "NEW_TEXT\n");
    const review = reviewProposal(proposal);
    expect(review).toContain("OLD_TEXT");
    expect(review).toContain("NEW_TEXT");
    expect(readFileSync(path, "utf8")).toBe("OLD_TEXT\n");
  });

  test("proposal review shows the body of new, removed and changed files", () => {
    const r = rig();
    const oldPath = memoryPath(r.bot, "topics/old.md");
    mkdirSync(join(oldPath, ".."), { recursive: true });
    writeFileSync(oldPath, "REMOVED BODY LINE\n");
    const memory = proposeMemoryChange(r.store, r.bot.id, [
      { path: "topics/new.md", content: "NEW TOPIC BODY LINE\n" },
      { path: "topics/old.md", content: null },
    ]);
    const memoryReview = reviewProposal(memory);
    expect(memoryReview).toContain("NEW TOPIC BODY LINE");
    expect(memoryReview).toContain("REMOVED BODY LINE");

    const skill = proposeSkillChange(r.store, r.bot.id, "brain", {
      "SKILL.md": "NEW SKILL BODY\n",
      "scripts/save.sh": "echo SCRIPT BODY\n",
    });
    const skillReview = reviewProposal(skill);
    expect(skillReview).toContain("NEW SKILL BODY");
    expect(skillReview).toContain("echo SCRIPT BODY");
  });

  test("approving a stale proposal is refused and overwrites nothing", () => {
    const r = rig();
    const path = memoryPath(r.bot, "index.md");
    writeFileSync(path, "ORIGINAL\n");
    const first = proposeMemoryFile(r.store, r.bot.id, "index.md", "FIRST\n");
    const second = proposeMemoryFile(r.store, r.bot.id, "index.md", "SECOND\n");
    approveProposal(r.store, first.id);
    expect(() => approveProposal(r.store, second.id)).toThrow("stale");
    expect(readFileSync(path, "utf8")).toBe("FIRST\n");
    expect(getProposal(r.store, second.id).state).toBe("pending");

    writeFileSync(path, "EXTERNAL EDIT\n");
    const third = proposeMemoryFile(r.store, r.bot.id, "index.md", "THIRD\n");
    writeFileSync(path, "ANOTHER EXTERNAL EDIT\n");
    expect(() => approveProposal(r.store, third.id)).toThrow("stale");
    expect(readFileSync(path, "utf8")).toBe("ANOTHER EXTERNAL EDIT\n");
  });

  test("a stale multi-file proposal applies none of its changes", () => {
    const r = rig();
    const firstPath = memoryPath(r.bot, "topics/first.md");
    const secondPath = memoryPath(r.bot, "topics/second.md");
    mkdirSync(join(firstPath, ".."), { recursive: true });
    writeFileSync(secondPath, "SECOND BEFORE\n");
    const proposal = proposeMemoryChange(r.store, r.bot.id, [
      { path: "topics/first.md", content: "FIRST AFTER\n" },
      { path: "topics/second.md", content: "SECOND AFTER\n" },
    ]);
    writeFileSync(secondPath, "SECOND EXTERNAL\n");
    expect(() => approveProposal(r.store, proposal.id)).toThrow("stale");
    expect(existsSync(firstPath)).toBe(false);
    expect(readFileSync(secondPath, "utf8")).toBe("SECOND EXTERNAL\n");
  });

  test("a file already holding the after text counts as applied and completes the approval", () => {
    const r = rig();
    const singlePath = memoryPath(r.bot, "index.md");
    writeFileSync(singlePath, "BEFORE\n");
    const single = proposeMemoryFile(r.store, r.bot.id, "index.md", "AFTER\n");
    writeFileSync(singlePath, "AFTER\n");
    expect(approveProposal(r.store, single.id).state).toBe("applied");
    expect(readFileSync(singlePath, "utf8")).toBe("AFTER\n");

    const firstPath = memoryPath(r.bot, "topics/first.md");
    const secondPath = memoryPath(r.bot, "topics/second.md");
    mkdirSync(join(firstPath, ".."), { recursive: true });
    writeFileSync(secondPath, "SECOND BEFORE\n");
    const multi = proposeMemoryChange(r.store, r.bot.id, [
      { path: "topics/first.md", content: "FIRST AFTER\n" },
      { path: "topics/second.md", content: "SECOND AFTER\n" },
    ]);
    writeFileSync(firstPath, "FIRST AFTER\n");
    const applied = approveProposal(r.store, multi.id);
    expect(applied.state).toBe("applied");
    expect(readFileSync(firstPath, "utf8")).toBe("FIRST AFTER\n");
    expect(readFileSync(secondPath, "utf8")).toBe("SECOND AFTER\n");
  });

  test("a proposal for an unknown bot is refused", () => {
    const r = rig();
    expect(() => proposeMemoryFile(r.store, "nobody", "index.md", "x")).toThrow("no bot");
  });

  test("approving or rejecting keeps the proposal's recorded source chat", () => {
    const r = rig();
    const approved = proposeMemoryFile(r.store, r.bot.id, "topics/approved.md", "A\n", {
      chat: "C-1",
    });
    expect(approved.chat).toBe("C-1");
    expect(getProposal(r.store, approved.id).chat).toBe("C-1");
    const applied = approveProposal(r.store, approved.id);
    expect(applied.chat).toBe("C-1");
    expect(getProposal(r.store, approved.id).chat).toBe("C-1");

    const rejectedProposal = proposeMemoryFile(r.store, r.bot.id, "topics/rejected.md", "B\n", {
      chat: "C-2",
    });
    const rejected = rejectProposal(r.store, rejectedProposal.id);
    expect(rejected.chat).toBe("C-2");
    expect(getProposal(r.store, rejectedProposal.id).chat).toBe("C-2");
  });

  test("paths are normalised and a file named twice is refused when proposed", () => {
    const r = rig();
    expect(() =>
      proposeMemoryChange(r.store, r.bot.id, [
        { path: "topics/x.md", content: "one\n" },
        { path: "topics/./x.md", content: "two\n" },
      ]),
    ).toThrow("appears twice");
    expect(() =>
      proposeSkillChange(r.store, r.bot.id, "brain", {
        "SKILL.md": "# skill\n",
        "scripts/./x.sh": "one\n",
        "scripts/x.sh": "two\n",
      }),
    ).toThrow("appears twice");

    const memory = proposeMemoryFile(r.store, r.bot.id, "topics/./x.md", "x\n");
    expect(memory.changes[0]?.path).toBe("topics/x.md");
    const skill = proposeSkillChange(r.store, r.bot.id, "brain", {
      "./SKILL.md": "# skill\n",
      "./scripts/x.sh": "echo x\n",
    });
    expect(skill.changes.map((change) => change.path)).toEqual(["SKILL.md", "scripts/x.sh"]);
  });

  test("memory paths with a memory prefix resolve to the same file when proposed and approved", () => {
    const r = rig();
    const nestedPath = memoryPath(r.bot, "memory/a.md");
    mkdirSync(join(nestedPath, ".."), { recursive: true });
    writeFileSync(nestedPath, "NESTED OLD\n");
    const nested = proposeMemoryFile(r.store, r.bot.id, "memory/memory/a.md", "NESTED NEW\n");
    expect(nested.changes).toEqual([
      { path: "memory/a.md", before: "NESTED OLD\n", after: "NESTED NEW\n" },
    ]);
    approveProposal(r.store, nested.id);
    expect(readFileSync(nestedPath, "utf8")).toBe("NESTED NEW\n");
    expect(existsSync(memoryPath(r.bot, "a.md"))).toBe(false);

    const rootPath = memoryPath(r.bot, "a.md");
    writeFileSync(rootPath, "ROOT OLD\n");
    const dot = proposeMemoryFile(r.store, r.bot.id, "./memory/a.md", "ROOT NEW\n");
    expect(dot.changes).toEqual([{ path: "a.md", before: "ROOT OLD\n", after: "ROOT NEW\n" }]);
    approveProposal(r.store, dot.id);
    expect(readFileSync(rootPath, "utf8")).toBe("ROOT NEW\n");

    expect(() =>
      proposeMemoryChange(r.store, r.bot.id, [
        { path: "d.md", content: "one\n" },
        { path: "./memory/d.md", content: "two\n" },
      ]),
    ).toThrow("appears twice");
  });
});

describe("skill changes only through a proposal a person accepts", () => {
  test("a new skill is not on disk until approved, then it is mounted", () => {
    const r = rig();
    const directory = join(r.bot.ownFolder, "skills", "brain");
    const proposal = proposeSkillChange(r.store, r.bot.id, "brain", {
      "SKILL.md": "---\nname: brain\n---\nWrite notes.\n",
      "scripts/save.sh": "echo saved\n",
    });
    expect(proposal).toMatchObject({ kind: "skill", skill: "brain", state: "pending" });
    expect(existsSync(join(directory, "SKILL.md"))).toBe(false);
    expect(botSkillDirectories(r.bot)).toEqual([]);

    approveProposal(r.store, proposal.id);
    expect(readFileSync(join(directory, "SKILL.md"), "utf8")).toContain("Write notes.");
    expect(readFileSync(join(directory, "scripts", "save.sh"), "utf8")).toBe("echo saved\n");
    expect(botSkillDirectories(r.bot)).toEqual([directory]);
  });

  test("changing an existing skill records the before text, deletes a removed file, and reject keeps it", () => {
    const r = rig();
    const directory = join(r.bot.ownFolder, "skills", "brain");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "SKILL.md"), "OLD SKILL\n");
    writeFileSync(join(directory, "old.md"), "OLD FILE\n");

    const proposal = proposeSkillChange(r.store, r.bot.id, "brain", {
      "SKILL.md": "NEW SKILL\n",
      "old.md": null,
    });
    expect(proposal.changes.find((change) => change.path === "SKILL.md")?.before).toBe("OLD SKILL\n");
    rejectProposal(r.store, proposal.id);
    expect(readFileSync(join(directory, "SKILL.md"), "utf8")).toBe("OLD SKILL\n");
    expect(readFileSync(join(directory, "old.md"), "utf8")).toBe("OLD FILE\n");

    const second = proposeSkillChange(r.store, r.bot.id, "brain", {
      "SKILL.md": "NEW SKILL\n",
      "old.md": null,
    });
    approveProposal(r.store, second.id);
    expect(readFileSync(join(directory, "SKILL.md"), "utf8")).toBe("NEW SKILL\n");
    expect(existsSync(join(directory, "old.md"))).toBe(false);
  });

  test("a skill needs SKILL.md and a safe path", () => {
    const r = rig();
    expect(() =>
      proposeSkillChange(r.store, r.bot.id, "brain", { "guide.md": "no skill\n" }),
    ).toThrow("SKILL.md");
    expect(() =>
      proposeSkillChange(r.store, r.bot.id, "brain", {
        "SKILL.md": "# skill\n",
        "missing.md": null,
      }),
    ).toThrow("does not exist");
    expect(() =>
      proposeSkillChange(r.store, r.bot.id, "brain", {
        "SKILL.md": "x\n",
        "../escape.md": "bad\n",
      }),
    ).toThrow("leaves");
    expect(() =>
      proposeSkillChange(r.store, r.bot.id, "Brain!", { "SKILL.md": "x\n" }),
    ).toThrow();
  });

  test("only a person may accept a proposal", () => {
    const r = rig();
    const proposal = proposeMemoryFile(r.store, r.bot.id, "index.md", "x\n");
    expect(() =>
      approveProposal(r.store, proposal.id, { actor: "agent" as "person" }),
    ).toThrow("only a person");
    expect(pendingProposals(r.store)).toHaveLength(1);
    expect(() => getProposal(r.store, "missing")).toThrow("no proposal");
  });
});
