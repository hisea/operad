/**
 * `bun run lint [server|apps]`: oxlint's four rules (.oxlintrc.json) over the
 * server, the scripts and the whole desktop app, its Native Shell folders
 * included. `server` lints what needs no nsh and `apps` lints the Native Shell
 * folders (scripts/lint-paths.ts); with no part it lints all of them. The
 * type-aware rule reads each nsh folder's tsconfig.json, which extends the
 * `.nsh/tsconfig.json` nsh generates (and git ignores); when that is missing,
 * `nsh check` writes it first. Without nsh the lint cannot read those folders
 * and fails, saying so. On an x64 CPU too old for oxlint's glibc build it runs
 * the musl build of the same version (scripts/lint-native.ts).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { thisMachine, withOxlintEnv } from "./lint-native.ts";
import { NSH_FOLDERS, lintPathsOf, type LintPart } from "./lint-paths.ts";

const ROOT = join(import.meta.dir, "..");

function partOf(given: string | undefined): LintPart | undefined {
  if (given === undefined) return undefined;
  if (given === "server" || given === "apps") return given;
  console.error(`lint: unknown part "${given}"; the parts are server and apps`);
  process.exit(2);
}

const PATHS = lintPathsOf(partOf(process.argv[2]));

function run(command: string[], cwd: string, add: Record<string, string> = {}): number {
  return Bun.spawnSync(command, {
    cwd,
    env: { ...process.env, ...add },
    stdio: ["inherit", "inherit", "inherit"],
  }).exitCode;
}

for (const folder of NSH_FOLDERS.filter((item) => PATHS.includes(item))) {
  if (existsSync(join(ROOT, folder, ".nsh", "tsconfig.json"))) continue;
  const nsh = Bun.which("nsh");
  if (nsh === null) {
    console.error(`lint: ${folder} needs nsh's generated types (.nsh/), and nsh is not installed`);
    process.exit(1);
  }
  if (run([nsh, "check"], join(ROOT, folder)) !== 0) {
    console.error(`lint: nsh check failed in ${folder}`);
    process.exit(1);
  }
}

process.exit(
  withOxlintEnv(ROOT, thisMachine(), (env) => run(["bunx", "oxlint", ...PATHS], ROOT, env)),
);
