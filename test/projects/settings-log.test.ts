import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  LOG_HEAD_BYTES,
  LOG_TAIL_BYTES,
  ProjectSettingsError,
  capLogFile,
  capLogText,
  createProjectLogger,
  defaultProjectSettings,
  fileMatchesGlob,
  logCutLine,
  openProjectTask,
  openProjects,
  openStore,
  openTasks,
  projectLogDirectory,
  readProjectSettings,
  validateProjectSettings,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

describe("project settings", () => {
  test("the shipped schema is valid JSON and names the settings file", () => {
    const path = join(import.meta.dir, "..", "..", "src", "projects", "project.schema.json");
    const schema = JSON.parse(readFileSync(path, "utf8")) as {
      readonly $id: string;
      readonly properties: Record<string, unknown>;
    };
    expect(schema.$id).toBe("https://operad.io/schemas/project.schema.json");
    expect(Object.keys(schema.properties)).toContain("prepare");
    expect(Object.keys(schema.properties)).toContain("checks");
    expect(Object.keys(schema.properties)).toContain("mergedCheck");
    expect(Object.keys(schema.properties)).toContain("queues");
    expect(Object.keys(schema.properties)).toContain("doneBy");
    expect(Object.keys(schema.properties)).toContain("openerMayAccept");
    expect(Object.keys(schema.properties)).toContain("acceptByPerson");
  });

  test("acceptByPerson globs and review.acceptWhenClean validate and fill defaults", () => {
    const settings = validateProjectSettings({
      review: { queue: "default", acceptWhenClean: true },
      acceptByPerson: ["src/platform/**", "docs/*.md"],
    });
    expect(settings.review).toEqual({
      queue: "default",
      rounds: 2,
      acceptWhenClean: true,
    });
    expect(settings.acceptByPerson).toEqual(["src/platform/**", "docs/*.md"]);
    expect(validateProjectSettings({}).acceptByPerson).toEqual([]);
    expect(validateProjectSettings({ review: { queue: "default" } }).review).toEqual({
      queue: "default",
      rounds: 2,
      acceptWhenClean: false,
    });
    expect(() => validateProjectSettings({ acceptByPerson: "src/**" })).toThrow(
      /acceptByPerson/,
    );
    expect(() => validateProjectSettings({ acceptByPerson: [""] })).toThrow(
      /acceptByPerson\[0\]/,
    );
    expect(() =>
      validateProjectSettings({
        review: { queue: "default", acceptWhenClean: "yes" },
      }),
    ).toThrow(/review\.acceptWhenClean/);
    expect(fileMatchesGlob("src/platform/**", "src/platform/a/b.ts")).toBe(true);
    expect(fileMatchesGlob("src/platform/**", "src/platformx/a.ts")).toBe(false);
    expect(fileMatchesGlob("docs/*.md", "docs/a.md")).toBe(true);
    expect(fileMatchesGlob("docs/*.md", "docs/sub/a.md")).toBe(false);
    expect(fileMatchesGlob("**/*.ts", "a.ts")).toBe(true);
    expect(fileMatchesGlob("a/**/b.ts", "a/b.ts")).toBe(true);
    expect(fileMatchesGlob("a/**/b.ts", "a/x/y/b.ts")).toBe(true);
    expect(validateProjectSettings({ acceptByPerson: ["./src/**"] }).acceptByPerson).toEqual([
      "src/**",
    ]);
    expect(fileMatchesGlob("./docs/*.md", "./docs/a.md")).toBe(true);
    expect(fileMatchesGlob("./src/**", "src/a/b.ts")).toBe(true);
    expect(fileMatchesGlob("src/**", "./src/a/b.ts")).toBe(true);
    expect(() => validateProjectSettings({ acceptByPerson: ["../src/**"] })).toThrow(
      /acceptByPerson\[0\].*\.\./,
    );
    expect(() => fileMatchesGlob("src/../x/**", "src/x/a.ts")).toThrow(/\.\./);
    expect(() => fileMatchesGlob("src/**", "src/../x/a.ts")).toThrow(/\.\./);
  });

  test("validates every project setting and fills defaults", () => {
    const settings = validateProjectSettings({
      prepare: ["bun install"],
      checks: [
        "bun test",
        {
          run: "bash scripts/verify.sh",
          failed: {
            match: "^\\(fail\\) (.+?) \\[[0-9.]+m?s\\]$",
            rerun: "bun test -t {pattern}",
            max: 3,
          },
        },
      ],
      mergedCheck: {
        commands: ["true"],
        batch: 3,
      },
      queues: {
        default: { agents: ["pi"], places: 2 },
        review: { agents: ["claude"], places: 1 },
      },
      defaultQueue: "default",
      doneBy: "checks",
      commandTimeoutSecs: 60,
      stallSecs: 5,
    });
    expect(settings.prepare).toEqual(["bun install"]);
    expect(settings.checks).toHaveLength(2);
    expect(settings.mergedCheck.batch).toBe(3);
    expect(settings.queues["default"]).toEqual({ agents: ["pi"], places: 2 });
    expect(settings.doneBy).toBe("checks");
    expect(settings.mainBranch).toBe("main");
    expect(settings.worktreeRoot).toBe(".operad-worktrees");
    expect(settings.check).toEqual({ rerun: 0, flakyTask: 2 });
  });

  test("the old dev keys still load where they overlap", () => {
    const settings = validateProjectSettings({
      remote: "upstream",
      mainBranch: "trunk",
      worktrees: ".trees",
      prepare: ["echo hi"],
      gate: { commands: ["bun test"], commandTimeoutSecs: 30 },
      integration: { keyCommands: ["true"], batch: 2 },
      queues: { default: { agents: ["pi"], places: 2 } },
      defaultQueue: "default",
      doneBy: "checks",
    });
    expect(settings.remote).toBe("upstream");
    expect(settings.mainBranch).toBe("trunk");
    expect(settings.worktreeRoot).toBe(".trees");
    expect(settings.checks).toEqual(["bun test"]);
    expect(settings.mergedCheck).toEqual({ commands: ["true"], batch: 2 });
    expect(settings.queues["default"]).toEqual({ agents: ["pi"], places: 2 });
  });

  test("refuses invalid fields with their names", () => {
    expect(() => validateProjectSettings({ worktreeRoot: "/tmp/x" })).toThrow(
      /worktreeRoot: must be relative/,
    );
    expect(() => validateProjectSettings({ checks: [" "] })).toThrow(/checks\[0\]/);
    expect(() =>
      validateProjectSettings({
        checks: [{ run: "x", failed: { match: "(a)(b)", rerun: "y" } }],
      }),
    ).toThrow(/failed\.match: must have exactly one capture group/);
    expect(() => validateProjectSettings({ doneBy: "maybe" })).toThrow(/doneBy/);
    expect(() =>
      validateProjectSettings({
        queues: { only: { agents: ["pi"], places: 1 } },
        defaultQueue: "missing",
      }),
    ).toThrow(/defaultQueue/);
    expect(() => validateProjectSettings({ mergedCheck: { batch: 0 } })).toThrow(/batch/);
  });

  test("reads .operad/project.json and reports an invalid file without throwing", async () => {
    const root = await tempRoot();
    mkdirSync(join(root, ".operad"), { recursive: true });
    writeFileSync(
      join(root, ".operad", "project.json"),
      JSON.stringify({ prepare: ["echo ready"], doneBy: "checks" }),
    );
    const read = await readProjectSettings(root);
    expect(read.ok).toBe(true);
    expect(read.settings.prepare).toEqual(["echo ready"]);
    expect(read.settings.doneBy).toBe("checks");

    writeFileSync(join(root, ".operad", "project.json"), "{ not json");
    const bad = await readProjectSettings(root);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.message).toContain("not valid JSON");
    expect(bad.settings).toEqual(defaultProjectSettings());
  });

  test("a missing settings file means defaults", async () => {
    const root = await tempRoot();
    const read = await readProjectSettings(root);
    expect(read.ok).toBe(true);
    expect(read.settings.checks).toEqual([]);
    expect(read.settings.mergedCheck.batch).toBe(1);
  });

  test("a project with no checks opens code tasks that wait to be accepted", async () => {
    const root = await tempRoot();
    const path = join(root, "settings.json");
    const store = openStore({ path });
    try {
      const tasks = openTasks({ store });
      const settings = defaultProjectSettings();
      const unchecked = openProjectTask(
        tasks,
        {
          owner: { type: "project", id: "p" },
          opener: { type: "chat", id: "c" },
          message: "change code",
          rules: { doneBy: "checks" },
        },
        settings,
      );
      expect(unchecked.rules.checks).toEqual([]);
      expect(unchecked.rules.doneBy).toBe("accept");

      const opened = openProjectTask(
        tasks,
        {
          owner: { type: "project", id: "p" },
          opener: { type: "chat", id: "c" },
          message: "change code",
          rules: { queue: "default", checks: ["true"] },
        },
        settings,
      );
      expect(opened.rules.checks).toEqual(["true"]);
      expect(opened.rules.doneBy).toBe(settings.doneBy);
      expect(opened.rules.queue).toBe(settings.defaultQueue);
    } finally {
      store.close();
    }
  });

  test("openProjects uses the project settings file and its queues", async () => {
    const root = await tempRoot();
    mkdirSync(join(root, ".operad"), { recursive: true });
    writeFileSync(
      join(root, ".operad", "project.json"),
      JSON.stringify({
        checks: ["true"],
        doneBy: "checks",
        queues: { default: { agents: ["pi"], places: 1 } },
      }),
    );
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      const projects = openProjects({ store, projectPath: root, home: join(root, "home") });
      expect(projects.settings().checks).toEqual(["true"]);
      const task = projects.openTask({
        owner: { type: "project", id: root },
        opener: { type: "chat", id: "c" },
        message: "do it",
        rules: {},
      });
      expect(task.rules.checks).toEqual(["true"]);
      expect(task.rules.doneBy).toBe("checks");
    } finally {
      store.close();
    }
  });

  test("settings errors name the field", () => {
    let caught: unknown;
    try {
      validateProjectSettings({ mainBranch: 7 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ProjectSettingsError);
    expect(String(caught)).toContain("mainBranch");
  });
});

describe("check log capping", () => {
  test("keeps the first 2 MB and last 8 MB with a line saying how much was cut", async () => {
    const root = await tempRoot();
    const path = join(root, "big.log");
    const head = Buffer.alloc(LOG_HEAD_BYTES, "h");
    const middle = Buffer.alloc(1024 * 1024, "m");
    const tail = Buffer.alloc(LOG_TAIL_BYTES, "t");
    writeFileSync(path, Buffer.concat([head, middle, tail]));
    const cut = await capLogFile(path);
    expect(cut).toBe(middle.length);
    const text = readFileSync(path, "utf8");
    expect(text.startsWith("h".repeat(100))).toBe(true);
    expect(text.endsWith("t".repeat(100))).toBe(true);
    expect(text).toContain(logCutLine(middle.length));
    expect(text).toContain(`${middle.length} bytes were cut`);
    expect(text).not.toContain("m".repeat(100));
  });

  test("leaves a log under the limit unchanged", async () => {
    const root = await tempRoot();
    const path = join(root, "small.log");
    writeFileSync(path, "short\n");
    expect(await capLogFile(path)).toBe(0);
    expect(readFileSync(path, "utf8")).toBe("short\n");
  });

  test("capLogText cuts the middle and keeps both ends", () => {
    const cut = capLogText("abcdefghij", { headBytes: 3, tailBytes: 4 });
    expect(cut).toContain("abc");
    expect(cut).toContain("ghij");
    expect(cut).toContain("3 bytes were cut from this log.");
    expect(cut).not.toContain("def");
  });

  test("a very long log name is shortened so its file can be created", async () => {
    const root = await tempRoot();
    const logger = await createProjectLogger(root, "x".repeat(300));
    await logger.write("hello\n");
    expect(existsSync(logger.path)).toBe(true);
    expect(logger.path.length).toBeLessThan(260);
    expect(readFileSync(logger.path, "utf8")).toBe("hello\n");
  });

  test("a capped streaming log is not rewritten on every write", async () => {
    const root = await tempRoot();
    const logger = await createProjectLogger(root, "stream", {
      headBytes: 100,
      tailBytes: 200,
    });
    await logger.write("a".repeat(500));
    await logger.cap();
    const cappedSize = statSync(logger.path).size;
    for (let index = 0; index < 8; index += 1) {
      await logger.write("b".repeat(100));
    }
    expect(statSync(logger.path).size).toBeGreaterThan(cappedSize + 500);
    await logger.cap();
    expect(statSync(logger.path).size).toBeLessThanOrEqual(300 + 200);
    expect(readFileSync(logger.path, "utf8")).toContain("bytes were cut from this log");
  });
});

describe("project log folders", () => {
  test("every project name stays one folder inside the home logs", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const logs = join(home, "logs");
    const names = ["..", ".", ".x", "a/b", "a\\b", "/tmp/escape", "C:\\escape"];
    for (const name of names) {
      const directory = projectLogDirectory(home, name);
      expect(dirname(directory)).toBe(logs);
      const folder = basename(directory);
      expect(folder.length).toBeGreaterThan(0);
      expect(folder.startsWith(".")).toBe(false);
      expect(folder).not.toMatch(/^\.+$/);
      expect(folder).not.toContain("/");
      expect(folder).not.toContain("\\");
    }
  });

  test("distinct project ids give distinct folders and safe names stay as they are", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const long = "x".repeat(120);
    const ids = [
      "a/b",
      "a\\b",
      "a_b",
      ".x",
      "_x",
      `${long}-one`,
      `${long}-two`,
      "",
    ];
    const folders = ids.map((id) => basename(projectLogDirectory(home, id)));
    expect(new Set(folders).size).toBe(ids.length);
    expect(projectLogDirectory(home, "a_b")).toBe(join(home, "logs", "a_b"));
    expect(projectLogDirectory(home, "_x")).toBe(join(home, "logs", "_x"));
  });

  test("a hashed-looking or uppercase project id does not share another folder", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const hashed = basename(projectLogDirectory(home, "a/b"));
    expect(projectLogDirectory(home, hashed)).not.toBe(projectLogDirectory(home, "a/b"));
    expect(projectLogDirectory(home, "Abc")).not.toBe(projectLogDirectory(home, "abc"));
  });
});
