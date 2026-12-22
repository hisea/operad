/**
 * scripts/quick.ts: a check for the time of work, `bash scripts/verify.sh
 * quick`. It runs the type check, the lint and only the light test files that
 * reach a file changed against main through their imports. It never replaces
 * the check of a task or a merge (scripts/check.ts): a test that starts a
 * program or reads a file without importing it is not found, and `test/heavy/`
 * is never run.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
  LIGHT_PARALLEL_ENV,
  LINT_APPS_COMMAND,
  LINT_SERVER_COMMAND,
  checkedTestFiles,
  partOfPath,
  readChangedFiles,
  runShell,
  runTests,
} from "./check.ts";

export const QUICK_NOTE =
  "quick: this is not the check of a task or a merge; `bash scripts/verify.sh` is";

/** Files every test depends on without importing them. */
const EVERY_TEST: ReadonlySet<string> = new Set([
  "bunfig.toml",
  "package.json",
  "bun.lock",
  "tsconfig.json",
  "tsconfig.base.json",
  "test/preload.ts",
  "scripts/test/per-file-tmpdir.ts",
]);

/** The test files that are changed or import a changed file, directly or through others. */
export function testsReaching(
  changed: readonly string[],
  tests: readonly string[],
  importsOf: (file: string) => readonly string[],
): string[] {
  if (changed.some((file) => EVERY_TEST.has(file))) return [...tests];
  const wanted = new Set(changed);
  return tests.filter((test) => {
    const seen = new Set([test]);
    const queue = [test];
    for (const file of queue) {
      if (wanted.has(file)) return true;
      for (const next of importsOf(file)) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    return false;
  });
}

const SOURCE = /\.tsx?$/;
const ENDINGS: readonly string[] = ["", ".ts", ".tsx", "/index.ts"];

/** The files of the repository that a source file imports by a relative path. */
export function importsIn(cwd: string, file: string): string[] {
  if (!SOURCE.test(file) || !existsSync(join(cwd, file))) return [];
  const transpiler = new Bun.Transpiler({ loader: file.endsWith(".tsx") ? "tsx" : "ts" });
  return transpiler.scanImports(readFileSync(join(cwd, file), "utf8")).flatMap(({ path }) => {
    if (!path.startsWith(".")) return [];
    const target = resolve(cwd, dirname(file), path);
    const found = ENDINGS.map((ending) => `${target}${ending}`).find(
      (candidate) => statSync(candidate, { throwIfNoEntry: false })?.isFile() === true,
    );
    // A deleted file still counts as imported: its change is what broke the importer.
    return [relative(cwd, found ?? (SOURCE.test(target) ? target : `${target}.ts`))];
  });
}

async function main(): Promise<number> {
  const started = performance.now();
  const cwd = process.cwd();
  console.log(QUICK_NOTE);
  const changed = readChangedFiles(cwd);
  const nothing = changed.kind === "fallback" && changed.reason === "no changed files against main";
  const files = changed.kind === "changed" ? changed.files : [];
  const lightTests = checkedTestFiles(cwd).filter((file) => !file.startsWith("test/heavy/"));
  // With no way to tell what changed, every light test runs.
  const tests =
    changed.kind === "fallback" && !nothing
      ? lightTests
      : testsReaching(files, lightTests, (file) => importsIn(cwd, file));
  console.log(
    changed.kind === "fallback"
      ? `quick: ${changed.reason}`
      : `quick: changed files against main: ${files.length}`,
  );
  console.log(`quick: light test files that reach them: ${tests.length} of ${lightTests.length}`);
  const apps = files.some((file) => partOfPath(file) === "desktop" || partOfPath(file) === "phone");
  let exitCode = 0;
  for (const command of ["bunx tsc -b", LINT_SERVER_COMMAND, ...(apps ? [LINT_APPS_COMMAND] : [])]) {
    console.log(`quick: $ ${command}`);
    const code = await runShell(command, cwd, process.env);
    if (code !== 0) exitCode = code;
  }
  if (tests.length > 0) {
    // Only light files run and nothing beside them, so they get more workers than in the whole check.
    const env = { [LIGHT_PARALLEL_ENV]: "4", ...process.env };
    const outcome = await runTests({ cwd, env, files: tests });
    if (outcome.exitCode !== 0) exitCode = outcome.exitCode;
  }
  console.log(
    `quick: ${exitCode === 0 ? "passed" : "failed"} in ${((performance.now() - started) / 1000).toFixed(1)}s`,
  );
  console.log(QUICK_NOTE);
  return exitCode;
}

if (import.meta.main) process.exitCode = await main();
