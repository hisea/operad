import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

// The rewrite's working name, put together so this file does not carry it.
const WORKING_NAME = ["operad", "next"].join("-");

// Files that must keep the working name, each with the reason. The home was
// `~/.operad-next` until 2026-12-21, and rows stored then hold absolute paths
// under it. The steps left for the owner are in `docs/backlog/before-release.md`.
const KEPT: Readonly<Record<string, string>> = {
  "src/platform/home-paths.ts": "reads the paths stored under the home's earlier name",
  "test/agents/pi/moved-home.test.ts": "moves a home from its earlier name",
  "test/store/home-paths.test.ts": "reads paths under the home's earlier name",
};

// History and plans name the working name on purpose.
function isRecord(path: string): boolean {
  return path.startsWith("docs/backlog/") || path.startsWith("docs/research/") || basename(path) === "MUTATIONS.md";
}

function git(cwd: string, args: readonly string[]): string {
  const run = Bun.spawnSync(["git", ...args], { cwd });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${run.stderr.toString()}`);
  return run.stdout.toString();
}

// The tracked files that carry the working name in their path or content.
function carriers(root: string): string[] {
  return git(root, ["ls-files", "-z"])
    .split("\0")
    .filter((path) => path.length > 0 && !isRecord(path))
    .filter((path) => {
      if (path.toLowerCase().includes(WORKING_NAME)) return true;
      const file = join(root, path);
      // A file deleted and not yet staged is still listed.
      return existsSync(file) && readFileSync(file, "utf8").toLowerCase().includes(WORKING_NAME);
    });
}

describe("the working name", () => {
  test("is in no tracked file but the records and the files listed here", () => {
    const found = carriers(resolve(import.meta.dir, "../.."));
    expect(found.filter((path) => !(path in KEPT))).toEqual([]);
    // An exception that no longer carries the name is taken off the list.
    expect(Object.keys(KEPT).filter((path) => !found.includes(path))).toEqual([]);
  });

  test("is found in a tracked file, in any case, and not in a record", () => {
    const root = mkdtempSync(join(tmpdir(), "working-name-"));
    try {
      const write = (path: string, text: string): void => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      };
      write("docs/guide.md", `cd ~/Code/${WORKING_NAME}\n`);
      write("board.html", `<p>${WORKING_NAME.toUpperCase()}</p>\n`);
      write(`${WORKING_NAME}.json`, "{}\n");
      write("clean.md", "operad\n");
      write("docs/backlog/plan.md", WORKING_NAME);
      write("docs/research/note.md", WORKING_NAME);
      write("MUTATIONS.md", WORKING_NAME);
      git(root, ["init", "--quiet"]);
      git(root, ["add", "."]);
      write("untracked.md", WORKING_NAME);
      expect(carriers(root).sort()).toEqual(["board.html", "docs/guide.md", `${WORKING_NAME}.json`].sort());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
