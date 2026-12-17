// Runs the `operad` command (capabilities.process.execute grants the bare
// name). nsh looks the name up itself, in the absolute folders of the host's
// PATH only, in order: empty and relative entries are passed over (see
// ../operad-path-check). nsh 0.10 gives a child no environment of its own, so
// `operad` runs with the host's PATH as it is.
import { run } from "process";
import type { CommandResult } from "../src/logic/service";

/** `operad serve install` and `operad serve token` can take longer than nsh's default 30 seconds on a slow machine. */
const OPERAD_TIMEOUT_MS = 120_000;

/** Runs `operad` with `args` in `folder`; undefined when no absolute PATH folder has it. */
export async function runOperad(args: readonly string[], folder: string): Promise<CommandResult | undefined> {
  try {
    const result = await run("operad", [...args], { cwd: folder, timeoutMs: OPERAD_TIMEOUT_MS });
    return { code: result.code ?? null, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    if (typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT") return undefined;
    throw error;
  }
}
