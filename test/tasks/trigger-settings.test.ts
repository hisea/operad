/** The `triggers` of a project's settings, and what a trigger's task may and may not do. */

import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { projectSettingsPath, readProjectSettings, schemaProblems, type Task } from "../../src/index.ts";
import { endsByItself } from "../../src/tasks/chain-run.ts";
import { followUp } from "../../src/tasks/outcomes.ts";
import { triggerSettings, writeBriefs } from "../fixtures/trigger-world.ts";
import { tempRoot } from "../support.ts";

async function read(value: Record<string, unknown>) {
  const root = await tempRoot();
  writeBriefs(root);
  writeFileSync(projectSettingsPath(root), JSON.stringify(value));
  return readProjectSettings(root);
}

async function refusal(value: Record<string, unknown>): Promise<string> {
  const found = await read(value);
  if (found.ok) throw new Error("the settings were read");
  return found.message;
}

const agent = (more: Record<string, unknown> = {}) => ({ queue: "main", brief: "triage.md", ...more });
const person = (more: Record<string, unknown> = {}) => ({ person: true, ...more });
const kindsFrom = (kinds: Record<string, unknown>) =>
  triggerSettings({ run: "true" }, { kinds, defaultKind: Object.keys(kinds)[0] });

describe("trigger settings", () => {
  test("run and kind are required, and the rest has its defaults", async () => {
    const found = await read(triggerSettings({ run: "true" }));
    expect(found.ok && found.settings.triggers).toEqual({ news: { run: "true", kind: "triage", everyMinutes: 10, mostPerHour: 5 } });
    const all = triggerSettings({ run: "true", everyMinutes: 1440, mostPerHour: 60, queue: "main", off: true });
    const given = await read(all);
    expect(given.ok && given.settings.triggers?.["news"]).toEqual({
      run: "true",
      kind: "triage",
      everyMinutes: 1440,
      mostPerHour: 60,
      queue: "main",
      off: true,
    });
    expect(schemaProblems(all)).toEqual([]);
  });

  test("what a trigger may not say refuses the file, naming it", async () => {
    for (const [trigger, field] of [
      [{}, "triggers.news.run"],
      [{ run: "true", kind: undefined }, "triggers.news.kind"],
      [{ run: "true", everyMinutes: 0 }, "triggers.news.everyMinutes"],
      [{ run: "true", everyMinutes: 1441 }, "triggers.news.everyMinutes"],
      [{ run: "true", mostPerHour: 61 }, "triggers.news.mostPerHour"],
      [{ run: "true", queue: "none" }, "triggers.news.queue"],
      [{ run: "true", off: 1 }, "triggers.news.off"],
      [{ run: "true", every: 1 }, "triggers.news.every"],
      [{ run: "true", kind: "none" }, "triggers.news.kind"],
    ] as const) {
      expect(await refusal(triggerSettings(trigger))).toContain(field);
    }
    const named = { ...triggerSettings({ run: "true" }), triggers: { "New Issues": { run: "true", kind: "triage" } } };
    expect(await refusal(named)).toContain("small letters");
    expect(schemaProblems(named).join()).toContain("must match");
  });

  test("a project with no kinds can have no trigger", async () => {
    const value = { ...triggerSettings({ run: "true" }), kinds: undefined, defaultKind: undefined };
    expect(await refusal(value)).toContain("no kinds can have no trigger");
  });

  test("the chain begins with a kind that may change nothing, and a person stands before a change", async () => {
    const safe: readonly Record<string, unknown>[] = [
      { triage: agent({ changes: false }) },
      { triage: agent({ changes: false, then: "look" }), look: person({ then: "code" }), code: agent() },
      { triage: person({ then: "code" }), code: agent() },
      { triage: agent({ changes: false, then: "read" }), read: agent({ changes: false }) },
    ];
    for (const kinds of safe) expect((await read(kindsFrom(kinds))).ok).toBe(true);

    const unsafe: readonly Record<string, unknown>[] = [
      { triage: agent() },
      { triage: agent({ then: "look" }), look: person({ then: "code" }), code: agent() },
      { triage: agent({ changes: false, then: "code" }), code: agent() },
      { triage: agent({ changes: false, then: "code" }), code: agent({ then: "look" }), look: person() },
      // A review link is not held to reading only.
      { triage: agent({ changes: false, then: "review" }), review: agent({ changes: false, reviews: true }) },
    ];
    for (const kinds of unsafe) expect(await refusal(kindsFrom(kinds))).toContain("triggers.news.kind");
  });

  test("a trigger's task never ends by itself, and a follow-up keeps its chain", async () => {
    const found = await read(triggerSettings({ run: "true" }, { review: { queue: "main", rounds: 1 } }));
    if (!found.ok) throw new Error(found.message);
    const task = {
      id: "t",
      owner: { type: "project", id: "p" },
      opener: { type: "trigger", id: "news" },
      rules: { after: [], queue: "main", checks: [], doneBy: "checks", openerAuthorised: false },
      chain: [{ kind: "triage", doer: "agent" }, { kind: "look", doer: "person" }],
      chainRun: {},
      links: [],
    } as unknown as Task;
    expect(endsByItself(task, found.settings)).toBe(false);
    expect(endsByItself({ ...task, opener: { type: "session", id: "lead" } }, found.settings)).toBe(true);
    expect(followUp(task, "more", undefined)).toMatchObject({ kind: "triage", then: ["look"], opener: task.opener });
  });
});
