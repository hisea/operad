import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BRIEF_REVIEW_PATH,
  BRIEF_WORK_PATH,
  checkProjectBriefs,
  defaultBrief,
  ensureProjectBriefs,
  readProjectBrief,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

describe("project briefs", () => {
  test("a project with no brief gets both defaults and keeps an existing file untouched", async () => {
    const root = await tempRoot();
    const project = join(root, "project");
    mkdirSync(join(project, ".operad", "brief"), { recursive: true });
    writeFileSync(join(project, BRIEF_WORK_PATH), "my own work brief\n");
    const logged: string[] = [];
    expect(ensureProjectBriefs(project, (line) => logged.push(line))).toEqual([
      BRIEF_REVIEW_PATH,
    ]);
    expect(readFileSync(join(project, BRIEF_WORK_PATH), "utf8")).toBe("my own work brief\n");
    expect(readFileSync(join(project, BRIEF_REVIEW_PATH), "utf8")).toBe(defaultBrief("review"));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain(BRIEF_REVIEW_PATH);
    expect(logged[0]).toContain("commit");

    const again: string[] = [];
    expect(ensureProjectBriefs(project, (line) => again.push(line))).toEqual([]);
    expect(again).toEqual([]);

    const fresh = join(root, "fresh");
    mkdirSync(fresh);
    const lines: string[] = [];
    expect(ensureProjectBriefs(fresh, (line) => lines.push(line))).toEqual([
      BRIEF_WORK_PATH,
      BRIEF_REVIEW_PATH,
    ]);
    expect(readFileSync(join(fresh, BRIEF_WORK_PATH), "utf8")).toBe(defaultBrief("work"));
    expect(readFileSync(join(fresh, BRIEF_REVIEW_PATH), "utf8")).toBe(defaultBrief("review"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(BRIEF_WORK_PATH);
    expect(lines[0]).toContain(BRIEF_REVIEW_PATH);
    expect(lines[0]).toContain("commit");
  });

  test("a missing brief falls back to the default, and doctor reports what is missing or readable", async () => {
    const root = await tempRoot();
    const project = join(root, "project");
    mkdirSync(project);
    expect(readProjectBrief(project, "work")).toBe(defaultBrief("work"));
    expect(checkProjectBriefs(project)).toEqual({
      ok: false,
      detail: `${BRIEF_WORK_PATH} is missing; ${BRIEF_REVIEW_PATH} is missing`,
    });
    ensureProjectBriefs(project);
    expect(existsSync(join(project, BRIEF_WORK_PATH))).toBe(true);
    expect(checkProjectBriefs(project)).toEqual({
      ok: true,
      detail: `${BRIEF_WORK_PATH} and ${BRIEF_REVIEW_PATH} are readable`,
    });
    writeFileSync(join(project, BRIEF_WORK_PATH), "custom work\n");
    expect(readProjectBrief(project, "work")).toBe("custom work\n");
  });

  test("an unreadable brief falls back to the default and is reported unreadable", async () => {
    const root = await tempRoot();
    const project = join(root, "project");
    mkdirSync(join(project, ".operad", "brief", "work.md"), { recursive: true });
    expect(readProjectBrief(project, "work")).toBe(defaultBrief("work"));
    const status = checkProjectBriefs(project);
    expect(status.ok).toBe(false);
    expect(status.detail).toContain(`${BRIEF_WORK_PATH} cannot be read`);
  });
});
