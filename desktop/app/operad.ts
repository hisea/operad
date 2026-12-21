// Runs the `operad` command. In a packaged app, through `/usr/bin/env` with
// the PATH stored when it was packaged (./launchpath.ts,
// ../src/logic/launchpath.ts): opened from Finder, the app's own PATH has
// neither `operad` nor `bun`. From source, by the bare name
// (capabilities.process.execute grants it): nsh looks it up itself, in the
// absolute folders of the host's PATH only, in order; empty and relative
// entries are passed over (see ../operad-path-check). nsh 0.10 gives a child
// no environment of its own.
import { run } from "process";
import { operadCommand } from "../src/logic/launchpath";
import type { CommandResult } from "../src/logic/service";
import { LAUNCH_PATH } from "./launchpath";

/** `operad serve install` and `operad serve token` can take longer than nsh's default 30 seconds on a slow machine. */
const OPERAD_TIMEOUT_MS = 120_000;

/** `env`'s exit when it finds no program of that name. */
const ENV_NOT_FOUND = 127;

/** Runs `operad` with `args` in `folder`; undefined when it is not found. */
export async function runOperad(args: readonly string[], folder: string): Promise<CommandResult | undefined> {
  const { command, args: given } = operadCommand(args, LAUNCH_PATH);
  try {
    const result = await run(command, given, { cwd: folder, timeoutMs: OPERAD_TIMEOUT_MS });
    if (command !== "operad" && result.code === ENV_NOT_FOUND) return undefined;
    return { code: result.code ?? null, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    if (typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT") return undefined;
    throw error;
  }
}
