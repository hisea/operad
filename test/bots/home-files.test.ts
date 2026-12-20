// The protected files of the home are added to a profile without letting through what the profile already refuses.

import { describe, expect, test } from "bun:test";
import { dirname } from "node:path";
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
