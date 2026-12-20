/** A server killed with a bot's proposal open: the real start ends it, finishes an approved one, and tells the bot. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startServe } from "../../src/cli/serve.ts";
import { getProposal, listProposals, openStore } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const CHILD = join(import.meta.dir, "..", "fixtures", "bot-proposal-kill-child.ts");

async function crashed(mode: "asked" | "approved") {
  const root = await tempRoot();
  const home = join(root, "home");
  const folder = join(root, "helper");
  mkdirSync(home, { recursive: true });
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { fake: { sessions: 2 } } }));
  writeFileSync(join(home, "bots.json"), JSON.stringify({ bots: { helper: { folder, agent: "fake" } } }));
  const child = Bun.spawn({ cmd: ["bun", CHILD, home, folder, mode], stdout: "pipe", stderr: "pipe" });
  await child.exited;
  expect(child.signalCode, await new Response(child.stderr).text()).toBe("SIGKILL");
  return { home, folder };
}

function proposalState(home: string): string | undefined {
  const store = openStore({ path: join(home, "store.sqlite") });
  try {
    return listProposals(store)[0]?.state;
  } finally {
    store.close();
  }
}

describe("a server started after a crash with a proposal open", () => {
  test("a proposal nobody answered ends, its question closes, the bot is told, and nothing is written", async () => {
    const { home, folder } = await crashed("asked");
    expect(proposalState(home)).toBe("pending");
    const serve = await startServe({ home, port: 0, log: () => undefined });
    try {
      expect((await serve.chats.get("bot-helper"))?.pending).toEqual([]);
      const texts = (await serve.chats.get("bot-helper"))?.messages.map((message) => message.text) ?? [];
      expect(texts).toContain("Not applied: the server started again before an answer.");
      expect(existsSync(join(folder, "memory", "topics", "tea.md"))).toBe(false);
    } finally {
      await serve.stop();
    }
    expect(proposalState(home)).toBe("expired");
  });

  test("a proposal the person accepted before the crash is written, and the bot is told", async () => {
    const { home, folder } = await crashed("approved");
    expect(proposalState(home)).toBe("approved");
    const serve = await startServe({ home, port: 0, log: () => undefined });
    try {
      expect(readFileSync(join(folder, "memory", "topics", "tea.md"), "utf8")).toBe("oolong\n");
      const texts = (await serve.chats.get("bot-helper"))?.messages.map((message) => message.text) ?? [];
      expect(texts).toContain("Applied: memory file topics/tea.md.");
    } finally {
      await serve.stop();
    }
    const store = openStore({ path: join(home, "store.sqlite") });
    try {
      const [proposal] = listProposals(store);
      expect(proposal === undefined ? undefined : getProposal(store, proposal.id).state).toBe("applied");
    } finally {
      store.close();
    }
  });
});
