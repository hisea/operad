// The protected files of the home are added to a profile without letting through what the profile already refuses.

import { describe, expect, test } from "bun:test";
import { dirname } from "node:path";
import { botAccessProfile } from "../../src/bots/chat.ts";
import type { Bot } from "../../src/bots/bots.ts";
import { botsSettingsPath, defaultAccess, match, mcpSecretsPath, withHomeFilesProtected, type AccessProfile } from "../../src/index.ts";

const HOME = "/tmp/operad-home-files/home";

function verdict(profile: AccessProfile, tool: string, path: string): string {
  const found = match(profile, { tool, input: { path }, cwd: dirname(path) });
  return found.allow ? "allow" : found.ask === true ? "ask" : "deny";
}

describe("withHomeFilesProtected", () => {
  test("lets the list of bots be read and writes of both be refused, and the secrets not be read", () => {
    const profile = withHomeFilesProtected(defaultAccess(), HOME);
    expect(verdict(profile, "read", botsSettingsPath(HOME))).toBe("allow");
    expect(verdict(profile, "read", mcpSecretsPath(HOME))).toBe("deny");
    expect(verdict(profile, "write", botsSettingsPath(HOME))).toBe("deny");
    expect(verdict(profile, "write", mcpSecretsPath(HOME))).toBe("deny");
  });

  // The archive holds old copies of the store: no file of it is read or written, by a task or by a bot.
  test("keeps a task and a bot out of the archive", () => {
    const file = `${HOME}/archive/store/one.jsonl.zst`;
    const own = { name: "ada", agent: "fake", folder: `${HOME}/bots`, ownFolder: `${HOME}/bots/ada`, skillPaths: [] } as unknown as Bot;
    const bot = botAccessProfile(own, false, HOME);
    for (const profile of [withHomeFilesProtected(defaultAccess(), HOME), bot]) {
      expect(verdict(profile, "read", file)).toBe("deny");
      expect(verdict(profile, "write", file)).toBe("deny");
      expect(match(profile, { tool: "bash", input: { command: `zstd -dc ${file}` }, cwd: HOME }).allow).toBe(false);
    }
  });

  for (const [what, denied] of [
    ["the file itself", botsSettingsPath(HOME)],
    ["the folder above it", HOME],
    ["the folder above it, written with a slash", `${HOME}/`],
  ] as const) {
    test(`a profile that already denies ${what} still denies a read of the list of bots`, () => {
      const profile = withHomeFilesProtected({ ...defaultAccess(), denyPaths: [...(defaultAccess().denyPaths ?? []), denied] }, HOME);
      expect(verdict(profile, "read", botsSettingsPath(HOME))).toBe("deny");
      expect(profile.readPaths ?? []).not.toContain(botsSettingsPath(HOME));
      expect(verdict(profile, "write", botsSettingsPath(HOME))).toBe("deny");
    });
  }

  test("a second pass changes nothing", () => {
    const once = withHomeFilesProtected(defaultAccess(), HOME);
    expect(withHomeFilesProtected(once, HOME)).toEqual(once);
  });

  test("with no home it adds nothing", () => {
    const profile = defaultAccess();
    expect(withHomeFilesProtected(profile, undefined)).toBe(profile);
  });
});
