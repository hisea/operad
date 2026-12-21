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

/** The program that runs `operad` with a PATH of its own; nsh.json grants it. */
export const ENV_PROGRAM = "/usr/bin/env";

/** The command and arguments that run `operad` with `args`. */
export function operadCommand(args: readonly string[], launchPath: string | undefined): { readonly command: string; readonly args: string[] } {
  const folders = (launchPath ?? "").split(":").filter((folder) => folder.startsWith("/"));
  if (folders.length === 0) return { command: "operad", args: [...args] };
  return { command: ENV_PROGRAM, args: [`PATH=${folders.join(":")}`, "operad", ...args] };
}
