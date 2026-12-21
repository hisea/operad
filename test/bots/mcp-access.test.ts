/** A bot with tool servers of other makers: its tools follow its level, and no session of it reaches the files that hold the servers. */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  botAccessProfile,
  botsSettingsPath,
  mcpSecretsPath,
  match,
  MCP_TOOL,
  type AccessLevel,
  type Bot,
  type BotMcpServer,
} from "../../src/index.ts";

const SERVER: BotMcpServer = { name: "files", command: "npx", args: ["-y", "files@1.2.3"], envNames: [] };
const HOME = "/tmp/operad-mcp-access/home";

const bot = (access: AccessLevel, servers: readonly BotMcpServer[]): Bot => ({
  id: "reader",
  name: "reader",
  folder: join(HOME, "bot", "reader"),
  ownFolder: join(HOME, "bot", "reader"),
  agent: "claude",
  access,
  skillPaths: [],
  ...(servers.length === 0 ? {} : { mcpServers: servers }),
  createdAt: 0,
  updatedAt: 0,
});

function verdict(profile: ReturnType<typeof botAccessProfile>, tool: string, input: Record<string, unknown>): string {
  const found = match(profile, { tool, input, cwd: join(HOME, "bot", "reader") });
  return found.allow ? "allow" : found.ask === true ? "ask" : "deny";
}

describe("a tool of another maker follows the bot's level", () => {
  for (const background of [false, true]) {
    test(`asks first at plan and edits and goes at full, ${background ? "in a task" : "in the chat"}`, () => {
      const call = { server: "files", tool: "read_dir" };
      const asked = (level: AccessLevel): string => verdict(botAccessProfile(bot(level, [SERVER]), background, HOME), MCP_TOOL, call);
      expect(asked("plan")).toBe("ask");
      expect(asked("edits")).toBe("ask");
      expect(asked("full")).toBe("allow");
    });
  }

  test("a bot with no servers has no list, so nothing changes for it", () => {
    expect(botAccessProfile(bot("edits", []), false, HOME).allowMcp).toBeUndefined();
    expect(botAccessProfile(bot("edits", [SERVER]), false, HOME).allowMcp).toEqual([]);
  });
});

describe("the files that hold the servers and their secrets", () => {
  for (const level of ["plan", "edits", "full"] as const) {
    for (const background of [false, true]) {
      test(`are neither read nor written by a session at ${level}, ${background ? "in a task" : "in the chat"}`, () => {
        const profile = botAccessProfile(bot(level, [SERVER]), background, HOME);
        for (const path of [botsSettingsPath(HOME), mcpSecretsPath(HOME)]) {
          expect(verdict(profile, "write", { path, content: "x" }), `write ${path}`).toBe("deny");
          expect(verdict(profile, "edit", { path }), `edit ${path}`).toBe("deny");
          expect(verdict(profile, "read", { path }), `read ${path}`).toBe("deny");
          expect(verdict(profile, "bash", { command: `cat ${path}` }), `cat ${path}`).toBe("deny");
          expect(verdict(profile, "bash", { command: `echo {} > ${path}` }), `redirect ${path}`).toBe("deny");
        }
      });
    }
  }
});
