// What a finished review does to the task it read, on a store alone: no runner
// and no git. The rounds end to end are in test/heavy/review-auto.test.ts.

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  MAX_FINDING_FIELD_CHARS,
  MAX_FINDINGS_PER_REPLY,
  openStore,
  openTasks,
  type Task,
  type TaskFinding,
  type Tasks,
} from "../../src/index.ts";
import type { Chats } from "../../src/chats/types.ts";
import { ReviewRounds } from "../../src/tasks/review-rounds.ts";
import type { ServedProjects } from "../../src/tasks/served-projects.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p" } as const;
const OPENER = { type: "session", id: "lead" } as const;
const MAJOR: TaskFinding = { severity: "major", file: "src/a.ts", line: 12, summary: "missing test", fix: "add one" };

const findingsText = (value: unknown): string => `Checked the task.\n\n\`\`\`findings\n${JSON.stringify(value)}\n\`\`\``;

interface Answered {
  readonly tasks: Tasks;
  readonly reviewId: string;
  task(): Task;
}

// A task in review and its review finished with `result`. `review` is the
// project's review setting as it is when the answer is read.
async function answered(
  result: string,
  options: { readonly review?: { queue: string; rounds: number } | undefined; readonly automatic?: boolean } = {},
): Promise<Answered> {
  const store = openStore({ path: join(await tempRoot(), "rounds.sqlite") });
  const tasks = openTasks({
    store,
    projectSettings: {
      defaultQueue: "default",
      queues: { default: { agents: ["fake"], places: 5 }, review: { agents: ["fake"], places: 5 } },
    },
    agents: { agents: { fake: { wallTimeSecs: 600, stallSecs: 600 } } },
  });
  const task = tasks.open({ id: "t", owner: PROJECT, opener: OPENER, message: "do t", rules: { queue: "default", checks: ["true"], doneBy: "accept" } });
  tasks.start(task.id);
  tasks.finishWork(task.id);
  tasks.checkPassed(task.id);
  const automatic = options.automatic !== false;
  const review = tasks.open({
    id: "r",
    owner: PROJECT,
    opener: OPENER,
    message: "review t",
    review: { of: task.id, commit: "abc" },
    ...(automatic ? { reviewAutomatic: true, reviewSeries: 0 } : {}),
    rules: { queue: "review", checks: [], doneBy: "checks" },
  });
  if (automatic) tasks.reviewStarted(task.id, review.id);
  tasks.start(review.id);
  tasks.finishWork(review.id, { changed: false, result });
  tasks.checkPassed(review.id);
  const settings = { mainBranch: "main", review: "review" in options ? options.review : { queue: "review", rounds: 2 } };
  // The rounds ask for the review setting and the project's folder, and nothing else here.
  const served = { of: () => ({ projects: { projectPath: "/nonexistent/p", settings: () => settings } }) };
  const rounds = new ReviewRounds(
    tasks,
    { note: () => undefined } as unknown as Chats,
    served as unknown as ServedProjects,
    () => undefined,
    () => undefined,
  );
  const finished = tasks.get(review.id);
  if (finished === undefined) throw new Error("no review");
  rounds.advanceReview(finished);
  return {
    tasks,
    reviewId: review.id,
    task: () => {
      const found = tasks.get(task.id);
      if (found === undefined) throw new Error("no task");
      return found;
    },
  };
}

describe("a finished review", () => {
  test("its reply for major findings is cleaned, capped and sent by the server", async () => {
    const messy: TaskFinding = {
      severity: "major",
      file: "src/a\nb\u001bc.ts",
      line: 7,
      summary: `first\nsecond\u0007${"x".repeat(MAX_FINDING_FIELD_CHARS + 20)}`,
      fix: `do\rit\u0000\u202E\u200B${"y".repeat(MAX_FINDING_FIELD_CHARS + 20)}`,
    };
    const f = await answered(findingsText([messy]));
    const message = f.task().messages.at(-1);
    expect(message?.sender).toEqual({ type: "server" });
    const lines = (message?.text ?? "").split("\n");
    expect(lines[0]).toBe("These are findings from the review of task t:");
    expect(lines).toHaveLength(2);
    const line = lines[1] ?? "";
    expect(line).toContain("major src/a b c.ts:7: first second");
    expect(line).not.toMatch(/[\u0000-\u001f]/);
    expect(line).not.toMatch(/\p{Cf}/u);
    expect(line.endsWith("…")).toBe(true);
    expect(line.length).toBeLessThan(MAX_FINDING_FIELD_CHARS * 3 + 80);
    expect(f.task().sentBack).toEqual([{ at: expect.any(Number), by: "review" }]);
  });

  test("one reply names at most the capped number of findings", async () => {
    const many = Array.from({ length: MAX_FINDINGS_PER_REPLY + 5 }, (_, index) => ({ ...MAJOR, file: `src/f${index}.ts`, summary: `missing test ${index}` }));
    const f = await answered(findingsText(many));
    const message = f.task().messages.at(-1)?.text ?? "";
    expect(message.split("\n")).toHaveLength(MAX_FINDINGS_PER_REPLY + 1);
    expect(message).toContain("src/f0.ts");
    expect(message).toContain(`src/f${MAX_FINDINGS_PER_REPLY - 1}.ts`);
    expect(message).not.toContain(`src/f${MAX_FINDINGS_PER_REPLY}.ts`);
  });

  test.each([
    ["major findings", [MAJOR], "review found major problems 1 times"],
    ["no finding", [], "review is clean"],
  ] as const)("with the project's review setting removed, %s leaves the task waiting and sends nothing", async (_name, findings, reason) => {
    const f = await answered(findingsText(findings), { review: undefined });
    expect(f.task()).toMatchObject({ state: "pending", reason });
    expect(f.task().step).toBeUndefined();
    expect(f.task().messages).toHaveLength(1);
  });

  test("a clean review the opener opened itself accepts nothing and changes no reason", async () => {
    const f = await answered(findingsText([]), { automatic: false });
    expect(f.task()).toMatchObject({ state: "pending", reason: "waiting for you to accept the task", accepted: false });
    expect(f.tasks.get(f.reviewId)).toMatchObject({ reviewHandled: true, findings: [] });
  });
});
