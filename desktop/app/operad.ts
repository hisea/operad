// Runs the `operad` command. In a packaged app, through `/usr/bin/env` with
// the PATH stored when it was packaged (./launchpath.ts,
// ../src/logic/launchpath.ts): opened from Finder, the app's own PATH has
// neither `operad` nor `bun`. From source, by the bare name
// (capabilities.process.execute grants it): nsh looks it up itself, in the
// absolute folders of the host's PATH only, in order; empty and relative
// entries are passed over (see ../operad-path-check). nsh 0.10 gives a child
// no environment of its own.
import { run } from "process";
import { runOperadWith } from "../src/logic/launchpath";
import type { CommandResult } from "../src/logic/service";
import { LAUNCH_PATH } from "./launchpath";

/** Runs `operad` with `args` in `folder`; undefined when it is not found. */
export function runOperad(args: readonly string[], folder: string): Promise<CommandResult | undefined> {
  return runOperadWith((command, given, options) => run(command, [...given], options), args, folder, LAUNCH_PATH);
}
