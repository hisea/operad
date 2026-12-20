import { describe, expect, test } from "bun:test";
import { CodexAdapter } from "../../src/agents/codex/index.ts";
import { taskAccess } from "../../src/tasks/runner.ts";
import { defaultProjectSettings } from "../../src/tasks/project-settings.ts";

describe("the access of a task's agent", () => {
  test("a link that only reads is held to read-only, and every other task is not", () => {
    const settings = defaultProjectSettings();
    expect(taskAccess(settings, true).readOnly).toBe(true);
    const open = taskAccess(settings, false);
    expect(open.readOnly).toBeUndefined();
    expect(open.background).toBe(true);
    expect(open.denyPaths).toEqual(taskAccess(settings, true).denyPaths);
  });

  test("the access a review gets is one every agent takes, codex included", () => {
    expect(new CodexAdapter().name).toBe("codex");
    expect(taskAccess(defaultProjectSettings(), false).level).toBeUndefined();
  });
});
