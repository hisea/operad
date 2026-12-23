/** What the HTTP interface says of the skills and tool servers a bot's chat has. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { findBot, specOf, writePin, type BotMcpServer } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { httpFixture, type HttpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

function writeSkill(parent: string, name: string, description: string): string {
  const folder = join(parent, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\nDo it.\n`);
  return folder;
}

async function refused(call: Promise<unknown>): Promise<number> {
  try {
    await call;
  } catch (error) {
    if (error instanceof OperadApiError) return error.status;
    throw error;
  }
  throw new Error("the request was not refused");
}

/** A bot of the given agent, with its chat's id and the folder of its own skills. */
async function botOf(f: HttpFixture, agent: string, extra: Record<string, unknown> = {}) {
  f.bots.apply({ name: "maker", agent, ...extra });
  const listed = (await f.api.listBots()).bots.find((item) => item.name === "maker");
  const bot = listed === undefined ? undefined : findBot(f.store, listed.id);
  if (listed === undefined || bot === undefined) throw new Error("no bot");
  return { bot, chat: listed.chat, own: join(bot.ownFolder, "skills") };
}

describe("the skills of a bot's chat", () => {
  test("are its own and the ticked ones, each with its description on one line, cut short, read at each request", async () => {
    const f = await httpFixture();
    const ticked = writeSkill(join(await tempRoot(), "given"), "pdf", "|\n  Reads\n  PDF files.");
    const { chat, own } = await botOf(f, "claude", { skillPaths: [ticked] });
    expect((await f.api.readChatTools(chat)).skills).toEqual([{ name: "pdf", description: "Reads PDF files." }]);

    const added = writeSkill(own, "long", "x".repeat(400));
    expect((await f.api.readChatTools(chat)).skills).toEqual([
      { name: "long", description: `${"x".repeat(160)}...` },
      { name: "pdf", description: "Reads PDF files." },
    ]);
    rmSync(added, { recursive: true });
    expect((await f.api.readChatTools(chat)).skills.map((skill) => skill.name)).toEqual(["pdf"]);
    await f.stop();
  });

  test("an agent that takes no skills or no tool servers has none", async () => {
    const f = await httpFixture();
    const { chat, own } = await botOf(f, "radian", { mcpServers: [{ name: "files", command: "files-server", args: [], envNames: [] }] });
    writeSkill(own, "pdf", "Reads PDF files.");
    expect(await f.api.readChatTools(chat)).toEqual({ skills: [], toolServers: [] });
    await f.stop();
  });

  test("a chat that is not a bot's has no such list", async () => {
    const f = await httpFixture();
    const task = (await f.api.openTask("alpha", { title: "t", text: "do t" })).id;
    expect(await refused(f.api.readChatTools(task))).toBe(409);
    expect(await refused(f.api.readChatTools("bot-nobody"))).toBe(404);
    await f.stop();
  });
});

describe("the tool servers of a bot's chat", () => {
  test("are said by name and state only: on, off by the person or by their no, and waiting for the person", async () => {
    const f = await httpFixture();
    const server = (name: string, off = false): BotMcpServer => ({
      name,
      command: "secret-server",
      args: ["--token", "hunter2-hunter2"],
      envNames: [],
      ...(off ? { off: true } : {}),
    });
    const servers = [server("fine"), server("stopped", true), server("asked"), server("declined")];
    const { bot, chat } = await botOf(f, "claude", { mcpServers: servers });
    const mask = { text: (text: string) => text };
    writePin(f.store, bot.id, "asked", { spec: specOf(server("asked")), tools: [], asked: { hash: "h", question: "q" } }, mask);
    writePin(f.store, bot.id, "declined", { spec: specOf(server("declined")), tools: [], declined: "h" }, mask);
    const tools = await f.api.readChatTools(chat);
    expect(tools.toolServers).toEqual([
      { name: "fine", state: "on" },
      { name: "stopped", state: "off" },
      { name: "asked", state: "waiting" },
      { name: "declined", state: "off" },
    ]);
    expect(JSON.stringify(tools)).not.toContain("secret-server");
    expect(JSON.stringify(tools)).not.toContain("hunter2");
    await f.stop();
  });
});
