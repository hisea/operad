/**
 * `bun run lint`: oxlint's four rules (.oxlintrc.json) over the server, the
 * scripts and the whole desktop app, its Native Shell folders included. The
 * type-aware rule reads each nsh folder's tsconfig.json, which extends the
 * `.nsh/tsconfig.json` nsh generates (and git ignores); when that is missing,
 * `nsh check` writes it first. Without nsh the lint cannot read those folders
 * and fails, saying so.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const NSH_FOLDERS = ["desktop/app", "desktop/chat-check", "desktop/operad-path-check", "ios/tailnet-probe"];
const PATHS = ["src", "test", "scripts", "bin", "desktop/src", "desktop/test", ...NSH_FOLDERS];

function run(command: string[], cwd: string): number {
  return Bun.spawnSync(command, { cwd, stdio: ["inherit", "inherit", "inherit"] }).exitCode;
}

for (const folder of NSH_FOLDERS) {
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

process.exit(run(["bunx", "oxlint", ...PATHS], ROOT));
