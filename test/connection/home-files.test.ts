// The files of the home that no session may change: a project's own chat is given the same rule as a bot's,
// and a chat opened before the rule takes it at its next message.

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { botsSettingsPath, match, mcpSecretsPath, type AccessProfile } from "../../src/index.ts";
import { projectChatId } from "../../src/connection/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { chatEvent, httpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

function verdict(profile: AccessProfile, tool: string, input: Record<string, unknown>, cwd: string): string {
  const found = match(profile, { tool, input, cwd });
  return found.allow ? "allow" : found.ask === true ? "ask" : "deny";
}

/** What a session with the profile may do to the two files of the home. */
function checkHomeFiles(profile: AccessProfile, home: string, cwd: string): void {
  const bots = botsSettingsPath(home);
  const secrets = mcpSecretsPath(home);
  for (const path of [bots, secrets]) {
    expect(verdict(profile, "write", { path, content: "x" }, cwd), `write ${path}`).toBe("deny");
    expect(verdict(profile, "edit", { path }, cwd), `edit ${path}`).toBe("deny");
    expect(verdict(profile, "bash", { command: `echo {} > ${path}` }, cwd), `redirect ${path}`).toBe("deny");
  }
  // The secrets are not read; the list of bots is.
  expect(verdict(profile, "read", { path: secrets }, cwd)).toBe("deny");
  expect(verdict(profile, "bash", { command: `cat ${secrets}` }, cwd)).toBe("deny");
  expect(verdict(profile, "read", { path: bots }, cwd)).toBe("allow");
  // What was denied before still is.
  expect(profile.denyPaths).toContain("~/.ssh");
}

describe("a project's own chat", () => {
  test("is opened with the files of the home protected, and what was denied before is still denied", async () => {
    const home = await tempRoot();
    const f = await httpFixture({ home });
    try {
      await f.api.sendMessage(projectChatId("alpha"), { text: "hello" });
      const session = await f.adapter.session();
      checkHomeFiles(session.request.access, home, session.request.cwd);
      session.text("ok");
      session.end("done", { sessionId: "s-1" });
      await chatEvent(f, projectChatId("alpha"), "message", 2);
    } finally {
      await f.stop();
    }
  });

  test("opened before the rule, takes it at its next message", async () => {
    const home = await tempRoot();
    const f = await httpFixture({ home });
    try {
      f.chats.open({ id: projectChatId("alpha"), agent: "fake", folder: join(f.root, "alpha") });
      expect((await f.chats.get(projectChatId("alpha")))?.access.denyPaths).not.toContain(botsSettingsPath(home));
      await f.api.sendMessage(projectChatId("alpha"), { text: "hello" });
      const session = await f.adapter.session();
      checkHomeFiles(session.request.access, home, session.request.cwd);
      session.text("ok");
      session.end("done", { sessionId: "s-1" });
      await chatEvent(f, projectChatId("alpha"), "message", 2);
    } finally {
      await f.stop();
    }
  });
});
