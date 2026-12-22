import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  findGit,
  GIT_NOT_INSTALLED,
  realGitFinderHost,
  type GitFinderHost,
} from "../../src/platform/git-program.ts";
import { cleanupTempRoots, tempRootSync } from "../support.ts";

afterAll(cleanupTempRoots);

interface Fake {
  readonly platform?: NodeJS.Platform;
  readonly env?: Record<string, string | undefined>;
  readonly onPath?: string | null;
  readonly files?: readonly string[];
  readonly xcode?: { code: number; out: string };
}

function fakeHost(fake: Fake): { host: GitFinderHost; runs: string[][] } {
  const runs: string[][] = [];
  const files = new Set(fake.files ?? []);
  return {
    runs,
    host: {
      platform: fake.platform ?? "linux",
      env: fake.env ?? { PATH: "/bin" },
      which: () => fake.onPath ?? null,
      exists: (path) => files.has(path),
      run: (cmd) => {
        runs.push([...cmd]);
        return fake.xcode ?? { code: 2, out: "" };
      },
    },
  };
}

const HOMEBREW = "/opt/homebrew/bin/git";
const STUB = "/usr/bin/git";
const TOOLS = "/Library/Developer/CommandLineTools";

describe("findGit", () => {
  test("a PATH without git finds none, on a real scan", () => {
    const empty = tempRootSync("nogit-");
    const found = findGit({
      ...realGitFinderHost(),
      platform: "linux",
      env: { PATH: empty },
    });
    expect(found).toBeUndefined();
    expect(GIT_NOT_INSTALLED).toBe("git is not installed");
  });

  test("a git program put on PATH later is found on the next call", () => {
    const dir = tempRootSync("late-git-");
    const probe = () =>
      findGit({ ...realGitFinderHost(), platform: "linux", env: { PATH: dir } });
    expect(probe()).toBeUndefined();
    const program = join(dir, "git");
    writeFileSync(program, "#!/bin/sh\nexit 0\n");
    chmodSync(program, 0o755);
    expect(probe()).toBe(program);
  });

  const XCODE_SELECT = ["/usr/bin/xcode-select", "-p"];
  const WINDOWS_GIT = join("C:\\Program Files", "Git", "cmd", "git.exe");

  interface Row {
    readonly name: string;
    readonly fake: Fake;
    readonly found: string | undefined;
    /** The commands run to decide; not looked at when unset. */
    readonly runs?: readonly (readonly string[])[];
  }

  const rows: readonly Row[] = [
    { name: "Linux returns the PATH answer and runs nothing", fake: { onPath: STUB }, found: STUB, runs: [] },
    {
      name: "macOS: a Homebrew git on PATH is trusted without xcode-select",
      fake: { platform: "darwin", onPath: HOMEBREW },
      found: HOMEBREW,
      runs: [],
    },
    {
      name: "macOS: a short PATH still finds Homebrew by its usual place",
      fake: { platform: "darwin", onPath: null, files: [HOMEBREW] },
      found: HOMEBREW,
    },
    {
      name: "macOS: the stub is refused when xcode-select -p fails",
      fake: { platform: "darwin", onPath: STUB, files: [STUB], xcode: { code: 2, out: "" } },
      found: undefined,
      runs: [XCODE_SELECT],
    },
    {
      name: "macOS: the stub is trusted when the selected directory holds a git",
      fake: { platform: "darwin", onPath: STUB, files: [`${TOOLS}/usr/bin/git`], xcode: { code: 0, out: TOOLS } },
      found: STUB,
    },
    {
      name: "macOS: a selected directory with no git in it is refused",
      fake: { platform: "darwin", onPath: STUB, xcode: { code: 0, out: TOOLS } },
      found: undefined,
    },
    {
      name: "macOS: xcode-select runs by absolute path, so a fake earlier on PATH is not used",
      fake: { platform: "darwin", env: { PATH: "/tmp/fake-bin" }, onPath: STUB, xcode: { code: 2, out: "" } },
      found: undefined,
      runs: [XCODE_SELECT],
    },
    {
      name: "Windows: the usual places are looked at when PATH has no git",
      fake: {
        platform: "win32",
        env: { PATH: "", ProgramFiles: "C:\\Program Files" },
        onPath: null,
        files: [WINDOWS_GIT],
      },
      found: WINDOWS_GIT,
    },
    {
      name: "Windows: nothing on PATH and nowhere else is not installed",
      fake: { platform: "win32", env: { PATH: "" }, onPath: null },
      found: undefined,
    },
  ];

  test.each([...rows])("$name", ({ fake, found, runs }) => {
    const made = fakeHost(fake);
    expect(findGit(made.host)).toBe(found);
    if (runs !== undefined) expect(made.runs).toEqual(runs.map((run) => [...run]));
  });
});
