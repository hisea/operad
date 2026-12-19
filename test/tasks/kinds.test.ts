import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  expandChain,
  failureReturnTarget,
  generatedDefaultChain,
  linksRunAgainAfterReturn,
  personLinkApprovesMerge,
  personReplyReturnTarget,
  projectSettingsPath,
  readProjectSettings,
  validateProjectSettings,
  type ChainLink,
} from "../../src/index.ts";
import { runDoctor } from "../../src/cli/doctor.ts";
import type { ServiceHost } from "../../src/cli/service.ts";
import { makeProject } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const EXAMPLE_KINDS = {
  plan: { queue: "opus", brief: "plan.md", changes: false, then: "approve" },
  approve: { person: true, then: "code" },
  code: { queue: "pi", brief: "work.md", then: "check" },
  check: { run: ["bun run checks"], queue: "checks", then: "review" },
  review: { queue: "review", brief: "review.md", reviews: true },
  image: { queue: "image", brief: "image.md", commit: "server", then: "look" },
  look: { person: true },
} as const;

const EXAMPLE_QUEUES = {
  opus: { agents: ["claude"], places: 1 },
  pi: { agents: ["pi"], places: 1 },
  checks: { places: 1 },
  review: { agents: ["claude"], places: 1 },
  image: { agents: ["codex"], places: 1 },
} as const;

const EXAMPLE_BRIEFS = ["plan.md", "work.md", "review.md", "image.md"] as const;

async function readWith(
  value: Record<string, unknown>,
  briefs: readonly string[] = EXAMPLE_BRIEFS,
) {
  const root = await tempRoot();
  mkdirSync(join(root, ".operad", "brief"), { recursive: true });
  for (const brief of briefs) {
    writeFileSync(join(root, ".operad", "brief", brief), `${brief}\n`);
  }
  writeFileSync(projectSettingsPath(root), JSON.stringify(value));
  const read = await readProjectSettings(root);
  return { root, read };
}

function exampleSettings(extra: Record<string, unknown> = {}) {
  return {
    defaultQueue: "pi",
    defaultKind: "code",
    queues: EXAMPLE_QUEUES,
    kinds: EXAMPLE_KINDS,
    ...extra,
  };
}

function link(
  kind: string,
  doer: ChainLink["doer"],
  flags: Partial<Pick<ChainLink, "changes" | "reviews">> = {},
): ChainLink {
  return {
    kind,
    doer,
    changes: flags.changes ?? doer === "agent",
    reviews: flags.reviews ?? false,
  };
}

const PLAN_CHAIN: readonly ChainLink[] = [
  link("plan", "agent", { changes: false }),
  link("approve", "person", { changes: false }),
  link("code", "agent"),
  link("check", "exec", { changes: false }),
  link("review", "agent", { changes: false, reviews: true }),
];
const CODE_CHECK: readonly ChainLink[] = [
  link("code", "agent"),
  link("check", "exec", { changes: false }),
];
const IMAGE_LOOK: readonly ChainLink[] = [
  link("image", "agent"),
  link("look", "person", { changes: false }),
];
const NO_CHANGING_AGENT: readonly ChainLink[] = [
  link("look", "person", { changes: false }),
  link("check", "exec", { changes: false }),
  link("review", "agent", { changes: false, reviews: true }),
];

describe("project kinds settings", () => {
  test("the two project schemas are equal and name kinds and defaultKind", async () => {
    const tasksPath = fileURLToPath(new URL("../../src/tasks/project.schema.json", import.meta.url));
    const projectsPath = fileURLToPath(
      new URL("../../src/projects/project.schema.json", import.meta.url),
    );
    const schema = JSON.parse(await readFile(tasksPath, "utf8")) as {
      properties?: Record<string, unknown>;
      $defs?: Record<string, unknown>;
      dependentRequired?: Record<string, readonly string[]>;
    };
    expect(JSON.parse(await readFile(projectsPath, "utf8"))).toEqual(schema);
    expect(schema.properties?.["kinds"]).toBeDefined();
    expect(schema.properties?.["defaultKind"]).toBeDefined();
    expect(schema.$defs?.["kind"]).toBeDefined();
    expect(schema.dependentRequired?.["kinds"]).toEqual(["defaultKind"]);
  });

  test("reads the example kinds and builds the example chains", async () => {
    const { read } = await readWith(exampleSettings());
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const code = expandChain(read.settings);
    expect(code.map((item) => item.kind)).toEqual(["code", "check", "review"]);
    expect(code[1]).toMatchObject({
      doer: "exec",
      queue: "checks",
      commands: ["bun run checks"],
      changes: false,
      reviews: false,
    });
    expect(code[2]).toMatchObject({
      doer: "agent",
      queue: "review",
      brief: "review.md",
      changes: false,
      reviews: true,
    });
    const plan = expandChain(read.settings, "plan");
    expect(plan.map((item) => item.kind)).toEqual([
      "plan",
      "approve",
      "code",
      "check",
      "review",
    ]);
    expect(plan[0]).toMatchObject({
      doer: "agent",
      queue: "opus",
      brief: "plan.md",
      changes: false,
      reviews: false,
    });
    expect(plan[1]).toMatchObject({ doer: "person", changes: false, reviews: false });
    const image = expandChain(read.settings, "image");
    expect(image.map((item) => item.kind)).toEqual(["image", "look"]);
    expect(image[0]).toMatchObject({
      doer: "agent",
      queue: "image",
      brief: "image.md",
      changes: true,
      reviews: false,
      commit: "server",
    });
  });

  test("a per-task then override replaces the links after the first kind", async () => {
    const { read } = await readWith(exampleSettings());
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(expandChain(read.settings, "code", ["check"]).map((item) => item.kind)).toEqual([
      "code",
      "check",
    ]);
    expect(
      expandChain(read.settings, "plan", ["code", "check"]).map((item) => item.kind),
    ).toEqual(["plan", "code", "check"]);
    expect(expandChain(read.settings, "code", []).map((item) => item.kind)).toEqual(["code"]);
    expect(() => expandChain(read.settings, "code", ["ghost"])).toThrow(/not a kind/);
    expect(() => expandChain(read.settings, "code", ["code"])).toThrow(/twice/);
    expect(() => expandChain(read.settings, "plan", ["code", "code"])).toThrow(/twice/);
  });

  test("reviews: true with changes not false is read-only", async () => {
    const { read } = await readWith(
      exampleSettings({
        kinds: {
          read: { queue: "pi", brief: "work.md", changes: true, reviews: true },
        },
        defaultKind: "read",
      }),
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.settings.kinds?.["read"]).toMatchObject({
      doer: "agent",
      changes: false,
      reviews: true,
    });
    expect(expandChain(read.settings)[0]).toMatchObject({
      changes: false,
      reviews: true,
    });
  });

  test("refuses an unknown then with a line naming the kind and field", async () => {
    const { read } = await readWith(
      exampleSettings({
        kinds: {
          code: { queue: "pi", brief: "work.md", then: "nowhere" },
        },
        defaultKind: "code",
      }),
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.message).toContain("kinds.code.then");
    expect(read.message).toContain('"nowhere" is not a kind');
  });

  test("refuses an unknown defaultKind", async () => {
    const { read } = await readWith(exampleSettings({ defaultKind: "nowhere" }));
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.message).toContain("defaultKind");
    expect(read.message).toContain('"nowhere" is not a kind');
  });

  test("refuses a kind with no doer", async () => {
    const { read } = await readWith(
      exampleSettings({
        kinds: { code: { queue: "pi" } },
        defaultKind: "code",
      }),
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.message).toContain("kinds.code");
    expect(read.message).toContain("one doer");
  });

  test("refuses a kind with two doers", async () => {
    const { read } = await readWith(
      exampleSettings({
        kinds: {
          code: { queue: "pi", brief: "work.md", run: ["true"] },
        },
        defaultKind: "code",
      }),
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.message).toContain("kinds.code");
    expect(read.message).toContain("exactly one doer");
  });

  test("refuses changes: false on a kind that is not an agent's", async () => {
    const { read } = await readWith(
      exampleSettings({
        kinds: {
          code: { run: ["true"], queue: "checks", changes: false },
        },
        defaultKind: "code",
      }),
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.message).toContain("kinds.code.changes");
    expect(read.message).toContain("only for an agent kind");
  });

  test("refuses reviews: true on a kind that is not an agent's", async () => {
    const { read } = await readWith(
      exampleSettings({
        kinds: {
          code: { run: ["true"], queue: "checks", reviews: true },
        },
        defaultKind: "code",
      }),
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.message).toContain("kinds.code.reviews");
    expect(read.message).toContain("only for an agent kind");
  });

  test("refuses commit on a kind that is not an agent's", async () => {
    const { read } = await readWith(
      exampleSettings({
        kinds: {
          code: { run: ["true"], queue: "checks", commit: "server" },
        },
        defaultKind: "code",
      }),
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.message).toContain("kinds.code.commit");
    expect(read.message).toContain("only for an agent kind");
  });

  test("refuses an agent kind whose queue has no agents", async () => {
    const { read } = await readWith(
      exampleSettings({
        kinds: {
          code: { queue: "checks", brief: "work.md" },
        },
        defaultKind: "code",
      }),
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.message).toContain("kinds.code.queue");
    expect(read.message).toContain('queue "checks" has no agents');
  });

  test("refuses an exec kind whose queue has agents", async () => {
    const { read } = await readWith(
      exampleSettings({
        kinds: {
          code: { run: ["true"], queue: "pi" },
        },
        defaultKind: "code",
      }),
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.message).toContain("kinds.code.queue");
    expect(read.message).toContain('queue "pi" has agents');
  });

  test("refuses a chain that meets the same kind twice, following then from every kind", async () => {
    const { read } = await readWith(
      exampleSettings({
        kinds: {
          start: { queue: "pi", brief: "work.md", then: "loop" },
          loop: { person: true, then: "loop" },
        },
        defaultKind: "start",
      }),
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.message).toContain("kinds.loop.then");
    expect(read.message).toContain('chain meets kind "loop" twice');
    expect(read.message).toContain("loop -> loop");
  });

  test("refuses an empty kinds object as an empty chain", async () => {
    const { read } = await readWith(
      exampleSettings({ kinds: {}, defaultKind: "code" }),
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.message).toContain("kinds");
    expect(read.message).toContain("at least one kind");
  });

  test("refuses a brief file that does not exist", async () => {
    const { read } = await readWith(exampleSettings(), ["work.md"]);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.message).toContain("kinds.plan.brief");
    expect(read.message).toContain(".operad/brief/plan.md");
    expect(read.message).toContain("does not exist");
  });
});

describe("the generated default chain", () => {
  test("review off: code then check, with no review link and no queue when checksQueue is unset", () => {
    const settings = validateProjectSettings({
      defaultQueue: "code",
      queues: {
        code: { agents: ["pi"], places: 1 },
        checks: { places: 2 },
      },
      checks: ["bun test"],
    });
    const generated = generatedDefaultChain(settings);
    expect(generated.links.map((item) => item.kind)).toEqual(["code", "check"]);
    expect(generated.links[0]).toMatchObject({
      kind: "code",
      doer: "agent",
      queue: "code",
      brief: "work.md",
      changes: true,
      reviews: false,
    });
    expect(generated.links[1]).toEqual({
      kind: "check",
      doer: "exec",
      commands: ["bun test"],
      changes: false,
      reviews: false,
    });
    expect(generated.links[1]?.queue).toBeUndefined();
    expect(generated.sources).toContainEqual({
      part: "check.queue",
      from: "no checksQueue (absent: check runs take no queue place)",
    });
    expect(generated.unexpressed.join("\n")).toContain('doneBy: "checks"');
    expect(generated.unexpressed.join("\n")).toContain("when its review is clean");
    expect(generated.unexpressed.join("\n")).toContain("openerMayAccept");
    expect(generated.unexpressed.join("\n")).toContain("task's own checks");
    expect(generated.unexpressed.join("\n")).toContain("prepare");
  });

  test("review on: code then check then review with the review queue and brief", () => {
    const settings = validateProjectSettings({
      defaultQueue: "code",
      queues: {
        code: { agents: ["pi"], places: 1 },
        checks: { places: 2 },
        review: { agents: ["claude"], places: 1 },
      },
      checks: ["bun test"],
      checksQueue: "checks",
      review: { queue: "review" },
    });
    const generated = generatedDefaultChain(settings);
    expect(generated.links.map((item) => item.kind)).toEqual(["code", "check", "review"]);
    expect(generated.links[2]).toEqual({
      kind: "review",
      doer: "agent",
      queue: "review",
      brief: "review.md",
      changes: false,
      reviews: true,
    });
    expect(generated.sources).toContainEqual({
      part: "review.presence",
      from: "review (present: the project's review rule opens a review)",
    });
    expect(expandChain(settings).map((item) => item.kind)).toEqual([
      "code",
      "check",
      "review",
    ]);
  });

  test("checksQueue set: the check link takes that queue", () => {
    const settings = validateProjectSettings({
      defaultQueue: "code",
      queues: {
        code: { agents: ["pi"], places: 1 },
        checks: { places: 2 },
      },
      checks: ["bun test"],
      checksQueue: "checks",
      review: { queue: "code" },
    });
    const generated = generatedDefaultChain(settings);
    expect(generated.links[1]).toMatchObject({
      kind: "check",
      doer: "exec",
      queue: "checks",
      commands: ["bun test"],
    });
    expect(generated.sources).toContainEqual({
      part: "check.queue",
      from: "checksQueue",
    });
    expect(generated.links.map((item) => item.kind)).toEqual([
      "code",
      "check",
      "review",
    ]);
  });
});

describe("pure chain rules, by the settled rule numbers", () => {
  test("rule 1: an exec failure or review critical/major returns to the nearest earlier changing agent link", () => {
    expect(failureReturnTarget(PLAN_CHAIN, 3)).toBe(2);
    expect(failureReturnTarget(PLAN_CHAIN, 4)).toBe(2);
    expect(failureReturnTarget(CODE_CHECK, 1)).toBe(0);
    expect(failureReturnTarget(IMAGE_LOOK, 1)).toBe(0);
    expect(failureReturnTarget(NO_CHANGING_AGENT, 1)).toBeUndefined();
    expect(failureReturnTarget(NO_CHANGING_AGENT, 2)).toBeUndefined();
  });

  test("rule 1: a person's reply at a person link returns to the nearest earlier agent link, changes: false included", () => {
    expect(personReplyReturnTarget(PLAN_CHAIN, 1)).toBe(0);
    expect(personReplyReturnTarget(IMAGE_LOOK, 1)).toBe(0);
    expect(personReplyReturnTarget(CODE_CHECK, 1)).toBe(0);
    expect(personReplyReturnTarget(NO_CHANGING_AGENT, 0)).toBeUndefined();
    expect(personReplyReturnTarget(NO_CHANGING_AGENT, 1)).toBeUndefined();
  });

  test("rules 2 and 3: every link after the link returned to runs again", () => {
    expect(linksRunAgainAfterReturn(PLAN_CHAIN, 2).map((item) => item.kind)).toEqual([
      "check",
      "review",
    ]);
    expect(linksRunAgainAfterReturn(PLAN_CHAIN, 0).map((item) => item.kind)).toEqual([
      "approve",
      "code",
      "check",
      "review",
    ]);
    expect(linksRunAgainAfterReturn(CODE_CHECK, 0).map((item) => item.kind)).toEqual([
      "check",
    ]);
    expect(linksRunAgainAfterReturn(CODE_CHECK, 1)).toEqual([]);
    expect(linksRunAgainAfterReturn(IMAGE_LOOK, 0).map((item) => item.kind)).toEqual([
      "look",
    ]);
    expect(linksRunAgainAfterReturn(NO_CHANGING_AGENT, 0).map((item) => item.kind)).toEqual([
      "check",
      "review",
    ]);
    expect(linksRunAgainAfterReturn(NO_CHANGING_AGENT, undefined)).toEqual([]);
  });

  test("rule 6: a last person link approves the merge, otherwise it approves only the next link", () => {
    expect(personLinkApprovesMerge(PLAN_CHAIN, 1)).toBe(false);
    expect(personLinkApprovesMerge(IMAGE_LOOK, 1)).toBe(true);
    expect(personLinkApprovesMerge(CODE_CHECK, 0)).toBe(false);
    expect(personLinkApprovesMerge(NO_CHANGING_AGENT, 0)).toBe(false);
    expect(personLinkApprovesMerge([link("look", "person", { changes: false })], 0)).toBe(true);
  });
});

describe("doctor shows the expanded chain with the project's own kind names", () => {
  async function doctorProjectLine(settings: Record<string, unknown>, briefs: readonly string[]) {
    const root = await tempRoot();
    const folder = join(root, "p");
    makeProject(folder, settings);
    mkdirSync(join(folder, ".operad", "brief"), { recursive: true });
    for (const brief of briefs) {
      writeFileSync(join(folder, ".operad", "brief", brief), `${brief}\n`);
    }
    writeFileSync(
      join(root, "projects.json"),
      JSON.stringify({ projects: { p: { path: "p" } } }),
    );
    const host: ServiceHost = {
      platform: "linux",
      uid: 1,
      userHome: "/nowhere",
      run: () => Promise.resolve({ code: 3, out: "inactive\n" }),
      write: () => undefined,
      remove: () => undefined,
      exists: () => false,
    };
    const lines = await runDoctor({
      home: root,
      port: 8766,
      service: {
        platform: "linux",
        label: "l",
        program: ["bun", "x"],
        home: root,
        port: 8766,
        path: "",
      },
      host,
      path: "",
      portFree: () => Promise.resolve(true),
    });
    return lines.find((item) => item.check === "project p");
  }

  test("prints the generated default chain's kinds", async () => {
    const line = await doctorProjectLine(
      {
        checks: ["true"],
        queues: { default: { agents: ["fake"], places: 1 } },
      },
      [],
    );
    expect(line?.ok).toBe(true);
    expect(line?.detail).toContain("tasks code → check");
  });

  test("prints the expanded chain of a project's kinds", async () => {
    const line = await doctorProjectLine(exampleSettings(), EXAMPLE_BRIEFS);
    expect(line?.ok).toBe(true);
    expect(line?.detail).toContain("tasks code → check → review");
  });
});
