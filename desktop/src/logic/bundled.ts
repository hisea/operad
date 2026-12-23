/**
 * The server a release build of the app carries in its Resources (ADR 0002
 * D10). The app does not run it from there: at its start it runs the server's
 * installer with the Bun beside it (`src/cli/app-server.ts`), which copies the
 * server out, restarts an older service on it, and says which program to run
 * `operad` with. A build without a server, or a run from source, has none.
 */
import { ENV_NOT_FOUND, ENV_PROGRAM, OPERAD_TIMEOUT_MS, type Runner } from "./launchpath";
import type { CommandResult } from "./service";

/** Bun reads no `.env` or `bunfig.toml` of the folder it runs in. */
const BUN_FLAGS: readonly string[] = ["--no-env-file", "--config=/dev/null"];

export interface ServerProgram {
  readonly bun: string;
  readonly script: string;
  /** What this computer's service runs: nothing, a copy from the app, or something else, which is left alone. */
  readonly service: "none" | "app" | "other";
  /** The service was just started on a newer server, so it may not answer yet. */
  readonly restarted: boolean;
}

export type BundledServer =
  /** The app carries no server. */
  | { readonly state: "none" }
  | { readonly state: "ready"; readonly program: ServerProgram }
  /** The installer failed: what it wrote. */
  | { readonly state: "failed"; readonly result: CommandResult };

/** What the installer printed, or undefined when it is not its line. */
export function readProgram(text: string): ServerProgram | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return undefined;
    const bun: unknown = Reflect.get(value, "bun");
    const script: unknown = Reflect.get(value, "script");
    const service: unknown = Reflect.get(value, "service");
    if (typeof bun !== "string" || typeof script !== "string" || !bun.startsWith("/") || !script.startsWith("/")) return undefined;
    if (service !== "none" && service !== "app" && service !== "other") return undefined;
    return { bun, script, service, restarted: Reflect.get(value, "restarted") === true };
  } catch {
    return undefined;
  }
}

/** Runs the installer of the server in the bundle's `resources` folder. */
export async function prepareWith(run: Runner, resources: string, folder: string): Promise<BundledServer> {
  if (!resources.startsWith("/")) return { state: "none" };
  const server = `${resources}/server`;
  const args = [`${server}/bun`, ...BUN_FLAGS, `${server}/src/cli/app-server.ts`, "--from", server];
  try {
    const done = await run(ENV_PROGRAM, args, { cwd: folder, timeoutMs: OPERAD_TIMEOUT_MS });
    // `env` found no Bun there: this build carries no server.
    if (done.code === ENV_NOT_FOUND) return { state: "none" };
    if (done.code !== 0) return { state: "failed", result: { code: done.code ?? null, stdout: done.stdout, stderr: done.stderr } };
    const program = readProgram(done.stdout);
    return program === undefined ? { state: "none" } : { state: "ready", program };
  } catch (error) {
    return { state: "failed", result: { code: null, stdout: "", stderr: error instanceof Error ? error.message : String(error) } };
  }
}

/** The command and arguments that run `operad` of a prepared server with `args`. */
export function programCommand(program: ServerProgram, args: readonly string[]): { readonly command: string; readonly args: string[] } {
  return { command: ENV_PROGRAM, args: [program.bun, ...BUN_FLAGS, program.script, ...args] };
}

/** Runs `operad` of a prepared server in `folder`. */
export async function runProgramWith(run: Runner, program: ServerProgram, args: readonly string[], folder: string): Promise<CommandResult> {
  const { command, args: given } = programCommand(program, args);
  const done = await run(command, given, { cwd: folder, timeoutMs: OPERAD_TIMEOUT_MS });
  return { code: done.code ?? null, stdout: done.stdout, stderr: done.stderr };
}
