/**
 * `bun run test:real`: the real-agent tests, one file after another.
 * `scripts/check.ts` never runs them. Each file skips when the program is not
 * installed or not signed in.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";

export const REAL_TEST_COMMAND = "bun run test:real";
export const REAL_TEST_SKIP_REASON = "real agent tests are not part of the check";
export const REAL_TEST_OPT_IN_ENV = "OPERAD_TEST_REAL";

/** Opt-in names the files already honour, so skip is only install or sign-in. */
export const REAL_TEST_FILE_ENV: Readonly<Record<string, string>> = {
  [REAL_TEST_OPT_IN_ENV]: "1",
  OPERAD_TEST_AGY: "1",
  OPERAD_CODEX_ACCEPTANCE: "1",
  OPERAD_TEST_RADIAN: "1",
};

const REAL_TEST_PATH = /^test\/agents\/[^/]+\/real-[^/]+\.test\.ts$/;

export function isRealAgentTestFile(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "");
  return REAL_TEST_PATH.test(normalized);
}

export function listRealAgentTestFiles(cwd: string): string[] {
  const found: string[] = [];
  const agentsDir = join(cwd, "test", "agents");
  let agents;
  try {
    agents = readdirSync(agentsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  agents.sort((left, right) => left.name.localeCompare(right.name));
  for (const agent of agents) {
    if (!agent.isDirectory()) continue;
    let entries;
    try {
      entries = readdirSync(join(agentsDir, agent.name), { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      const path = `test/agents/${agent.name}/${entry.name}`;
      if (isRealAgentTestFile(path)) found.push(path);
    }
  }
  return found;
}

export function agentNameOfRealTestFile(file: string): string {
  const normalized = file.replace(/\\/g, "/");
  const parts = normalized.split("/");
  return parts[2] ?? normalized;
}

export type RealTestKind = "ran" | "skipped" | "failed";

export function classifyRealTestOutput(output: string, exitCode: number): RealTestKind {
  if (exitCode !== 0) return "failed";
  const lines = output.split("\n");
  let pass = false;
  let skip = false;
  let fail = false;
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("(fail)")) fail = true;
    else if (trimmed.startsWith("(pass)")) pass = true;
    else if (trimmed.startsWith("(skip)")) skip = true;
  }
  if (fail) return "failed";
  if (pass) return "ran";
  if (skip) return "skipped";
  return "failed";
}

export interface RealTestFileRun {
  readonly exitCode: number;
  readonly output: string;
}

export type RealTestFileRunner = (
  file: string,
  env: Readonly<Record<string, string | undefined>>,
) => Promise<RealTestFileRun>;

export interface RunRealTestsOptions {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly runFile?: RealTestFileRunner | undefined;
  readonly write?: ((text: string) => void) | undefined;
}

export interface RunRealTestsOutcome {
  readonly exitCode: number;
  readonly files: readonly string[];
  readonly ran: readonly string[];
  readonly skipped: readonly string[];
  readonly failed?: string | undefined;
}

function stringEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) out[name] = value;
  }
  return out;
}

function realTestEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return { ...env, ...REAL_TEST_FILE_ENV };
}

async function spawnRealTestFile(
  file: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<RealTestFileRun> {
  const child = Bun.spawn(["bun", "test", "--timeout", "300000", file], {
    cwd,
    env: stringEnv(env),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, output: `${stdout}${stderr}` };
}

export async function runRealTests(options: RunRealTestsOptions): Promise<RunRealTestsOutcome> {
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const files = listRealAgentTestFiles(options.cwd);
  const env = realTestEnv(options.env ?? process.env);
  const runFile =
    options.runFile ??
    ((file: string, given: Readonly<Record<string, string | undefined>>) =>
      spawnRealTestFile(file, options.cwd, given));
  const ran: string[] = [];
  const skipped: string[] = [];
  for (const file of files) {
    const agent = agentNameOfRealTestFile(file);
    const outcome = await runFile(file, env);
    if (outcome.output.length > 0) {
      write(outcome.output);
      if (!outcome.output.endsWith("\n")) write("\n");
    }
    const kind = classifyRealTestOutput(outcome.output, outcome.exitCode);
    if (kind === "failed") {
      write(`test:real: failed ${agent}\n`);
      return {
        exitCode: outcome.exitCode === 0 ? 1 : outcome.exitCode,
        files,
        ran,
        skipped,
        failed: agent,
      };
    }
    if (kind === "skipped") {
      skipped.push(agent);
      write(
        `test:real: skipped ${agent}: the program is not installed or not signed in\n`,
      );
      continue;
    }
    ran.push(agent);
    write(`test:real: ran ${agent}\n`);
  }
  return { exitCode: 0, files, ran, skipped };
}

async function main(): Promise<void> {
  const result = await runRealTests({ cwd: process.cwd(), env: process.env });
  process.exitCode = result.exitCode;
}

if (import.meta.main) await main();
