/** The read view, and a change worked out against the reader's own rules before anyone is asked. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseEditLine,
  projectSettingsView,
  SettingsChangeRefused,
  textHash,
  validateProjectSettings,
  workOutSettingsChange,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const FILE = `{
  "remote": null,
  "defaultQueue": "pi",
  "queues": {
    "pi": { "agents": [{ "agent": "fake", "models": ["m1", "m2"] }], "places": 2 },
    "checks": { "places": 1 }
  },
  "checks": ["bun test"],
  "defaultKind": "code",
  "kinds": {
    "code": { "queue": "pi", "brief": "work.md", "then": "check" },
    "check": { "run": ["true"], "queue": "checks" }
  }
}
`;

async function project(): Promise<string> {
  const root = await tempRoot();
  mkdirSync(join(root, ".operad", "brief"), { recursive: true });
  for (const name of ["work.md", "plan.md"]) writeFileSync(join(root, ".operad", "brief", name), `${name}\n`);
  return root;
}

function work(text: string, path: string, ...lines: string[]) {
  return workOutSettingsChange(text, lines.map(parseEditLine), path);
}

function refusal(text: string, path: string, ...lines: string[]): string {
  try {
    work(text, path, ...lines);
  } catch (error) {
    if (error instanceof SettingsChangeRefused) return error.message;
    throw error;
  }
  throw new Error("the change was not refused");
}

describe("the settings as they are read", () => {
  test("each kind has its chain with doer, queue, brief, commands and flags", () => {
    const view = projectSettingsView(validateProjectSettings(JSON.parse(FILE)));
    expect(view.kinds.map((kind) => kind.kind)).toEqual(["code", "check"]);
    const code = view.kinds[0];
    expect(code?.chain.map((link) => link.kind)).toEqual(["code", "check"]);
    expect(code?.chain[0]).toEqual({
      kind: "code",
      doer: "agent",
      queue: "pi",
      brief: "work.md",
      changes: true,
      reviews: false,
    });
    expect(code?.chain[1]).toEqual({
      kind: "check",
      doer: "exec",
      queue: "checks",
      commands: ["true"],
      changes: false,
      reviews: false,
    });
    expect(view.default_chain.map((link) => link.kind)).toEqual(["code", "check"]);
    expect(view.generated_default_chain).toBeUndefined();
    expect(view.queues).toEqual([
      { queue: "pi", agents: [{ agent: "fake", models: ["m1", "m2"] }], places: 2 },
      { queue: "checks", agents: [], places: 1 },
    ]);
    expect(view.checks).toEqual(["bun test"]);
  });

  test("a project with no kinds shows the generated default chain and where it came from", () => {
    const view = projectSettingsView(
      validateProjectSettings({
        remote: null,
        defaultQueue: "pi",
        queues: { pi: { agents: ["fake"], places: 1 }, review: { agents: ["fake"], places: 1 } },
        checks: ["bun test"],
        review: { queue: "review", rounds: 3 },
      }),
    );
    expect(view.kinds).toEqual([]);
    expect(view.generated_default_chain?.links.map((link) => link.kind)).toEqual(["code", "check", "review"]);
    expect(view.generated_default_chain?.sources.some((source) => source.part === "check.commands")).toBe(true);
    expect(view.default_chain.map((link) => link.kind)).toEqual(["code", "check", "review"]);
    expect(view.review).toEqual({ queue: "review", rounds: 3 });
  });

  test("nothing of the home is in it: no tokens, agent settings or worker node files", () => {
    const text = JSON.stringify(projectSettingsView(validateProjectSettings(JSON.parse(FILE))));
    for (const word of ["token", "sessions", "wallTimeSecs", "ssh", "folder"]) {
      expect(text.includes(word)).toBe(false);
    }
  });
});

describe("a change worked out before anyone is asked", () => {
  test("a valid change gives the file after it, the changed lines and the hash to check later", async () => {
    const path = await project();
    const change = work(FILE, path, '/kinds/code/then = "check"', '/kinds/code/queue = "pi"', "/queues/pi/places = 3");
    expect(change.removed).toEqual(['    "pi": { "agents": [{ "agent": "fake", "models": ["m1", "m2"] }], "places": 2 },']);
    expect(change.added).toEqual(['    "pi": { "agents": [{ "agent": "fake", "models": ["m1", "m2"] }], "places": 3 },']);
    expect(change.chains).toEqual([]);
    expect(textHash(change.before)).toBe(textHash(FILE));
    expect(textHash(change.after)).not.toBe(textHash(FILE));
  });

  test("a chain change shows the chain before and after", async () => {
    const path = await project();
    const change = work(
      FILE,
      path,
      '/kinds/plan = {"queue": "pi", "brief": "plan.md", "changes": false, "then": "code"}',
      '/defaultKind = "plan"',
    );
    expect(change.chains).toEqual([
      "Chain from plan, before: none",
      "Chain from plan, after: plan -> code -> check (checks)",
      "Chain of a task that names no kind, before: code -> check (checks)",
      "Chain of a task that names no kind, after: plan -> code -> check (checks)",
    ]);
  });

  test("another exec kind stands with its own name, and only the project's check as checks", async () => {
    const path = await project();
    const change = work(
      FILE,
      path,
      '/kinds/package = {"run": ["pack"], "queue": "checks", "then": "check"}',
      '/kinds/code/then = "package"',
    );
    expect(change.chains).toContain("Chain from code, after: code -> package -> check (checks)");
  });

  test("adding a person link before the work is allowed, and shows the longer chain", async () => {
    const path = await project();
    const change = work(
      FILE,
      path,
      '/kinds/approve = {"person": true, "then": "code"}',
      '/kinds/plan = {"queue": "pi", "brief": "plan.md", "changes": false, "then": "approve"}',
      '/defaultKind = "plan"',
    );
    expect(change.chains.join("\n")).toContain("plan -> approve (person) -> code -> check (checks)");
  });

  test("an unknown then is refused with the reader's message", async () => {
    const path = await project();
    expect(refusal(FILE, path, '/kinds/code/then = "nowhere"')).toBe(
      'the project settings file ".operad/project.json" kinds.code.then: "nowhere" is not a kind',
    );
  });

  test("a kind with two doers is refused with the reader's message", async () => {
    const path = await project();
    expect(refusal(FILE, path, '/kinds/code/run = ["true"]')).toContain(
      "kinds.code: must have exactly one doer (agent, exec or person)",
    );
  });

  test("a kind twice in a chain is refused with the reader's message", async () => {
    const path = await project();
    expect(refusal(FILE, path, '/kinds/check/then = "code"')).toContain('chain meets kind "code" twice');
  });

  test("a brief that does not exist, an unknown queue and an unknown setting are refused", async () => {
    const path = await project();
    expect(refusal(FILE, path, '/kinds/code/brief = "missing.md"')).toContain("does not exist");
    expect(refusal(FILE, path, '/kinds/code/queue = "nowhere"')).toContain("is not one of the project's queues");
    expect(refusal(FILE, path, "/nothingLikeIt = 1")).toContain("is not a project setting");
  });

  test("what the reader accepts but the schema does not is refused: an old name, a wrong type", async () => {
    const path = await project();
    expect(refusal(FILE, path, '/gate = {"commands": ["true"]}')).toBe(
      'the project settings file ".operad/project.json" breaks project.schema.json: gate: is not a project setting',
    );
    expect(refusal(FILE, path, "/timeoutSecs = 5")).toContain("timeoutSecs: is not a project setting");
    expect(refusal(FILE, path, '/queues/pi/places = "many"')).toContain("queues.pi.places:");
  });

  test("a file that already breaks the schema can still take a change that breaks nothing new", async () => {
    const path = await project();
    const old = FILE.replace('"remote": null,', '"remote": null,\n  "timeoutSecs": 5,');
    const change = work(old, path, "/queues/pi/places = 3");
    expect(JSON.parse(change.after).queues.pi.places).toBe(3);
  });

  test("a change that says what the file already says is refused", async () => {
    const path = await project();
    expect(refusal(FILE, path, '/defaultQueue = "pi"')).toBe("the file already says that: nothing changes");
  });

  test("a file the reader refuses now is not changed", async () => {
    const path = await project();
    expect(refusal(FILE.replace('"then": "check"', '"then": "x"'), path, "/remote = null")).toContain("is not a kind");
  });

  test("a loosening is refused with one line", async () => {
    const path = await project();
    expect(refusal(FILE, path, "/checks = remove")).toBe(
      "checks: only the person changes that, by editing .operad/project.json",
    );
    expect(refusal(FILE, path, "/openerMayAccept = true")).toBe(
      "openerMayAccept: only the person changes that, by editing .operad/project.json",
    );
  });

  test("a tightening is allowed", async () => {
    const path = await project();
    const change = work(FILE, path, '/checks/- = "bun run lint"', '/acceptByPerson = ["docs/**"]');
    expect(JSON.parse(change.after).checks).toEqual(["bun test", "bun run lint"]);
  });

  test("a missing file is made from an empty object", async () => {
    const path = await project();
    const change = work("", path, '/defaultQueue = "default"');
    expect(JSON.parse(change.after)).toEqual({ defaultQueue: "default" });
  });
});
