/**
 * How the app runs `operad`. A packaged app opened from Finder gets the
 * system's short PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), which has neither
 * `operad` nor the `bun` it runs on, and nsh gives a child no environment of
 * its own. So the package script (`scripts/desktop-package.ts`) stores the
 * PATH that found them when the app was packaged (`app/launchpath.ts`), and
 * the app runs `operad` through `/usr/bin/env` with that PATH: `env` finds
 * `operad` on it, and `operad`'s `#!/usr/bin/env bun` finds `bun` on it. A run
 * from source (`nsh run`) has no stored PATH and runs `operad` on the host's
 * PATH, as before.
 */
import type { CommandResult } from "./service";

/** The program that runs `operad` with a PATH of its own; nsh.json grants it. */
export const ENV_PROGRAM = "/usr/bin/env";

/** The command and arguments that run `operad` with `args`. */
export function operadCommand(args: readonly string[], launchPath: string | undefined): { readonly command: string; readonly args: string[] } {
  const folders = (launchPath ?? "").split(":").filter((folder) => folder.startsWith("/"));
  if (folders.length === 0) return { command: "operad", args: [...args] };
  return { command: ENV_PROGRAM, args: [`PATH=${folders.join(":")}`, "operad", ...args] };
}

/** `env`'s exit when it finds no program of that name. */
export const ENV_NOT_FOUND = 127;

/** `operad serve install` and `operad serve token` can take longer than nsh's default 30 seconds on a slow machine. */
export const OPERAD_TIMEOUT_MS = 120_000;

/** Runs a program, as nsh's `run` from "process" does. */
export type Runner = (
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly timeoutMs: number },
) => Promise<{ readonly code?: number | null | undefined; readonly stdout: string; readonly stderr: string }>;

/**
 * Runs `operad` with `args` in `folder`, through `run`; undefined when it is
 * not found: the host's PATH has no `operad` (`run` throws ENOENT), or the
 * stored PATH has none (`env` exits 127).
 */
export async function runOperadWith(
  run: Runner,
  args: readonly string[],
  folder: string,
  launchPath: string | undefined,
): Promise<CommandResult | undefined> {
  const { command, args: given } = operadCommand(args, launchPath);
  try {
    const result = await run(command, given, { cwd: folder, timeoutMs: OPERAD_TIMEOUT_MS });
    if (command === ENV_PROGRAM && result.code === ENV_NOT_FOUND) return undefined;
    return { code: result.code ?? null, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    if (typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT") return undefined;
    throw error;
  }
}
