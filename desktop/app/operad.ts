// Runs the `operad` command. In a packaged app, through `/usr/bin/env` with
// the PATH stored when it was packaged (./launchpath.ts,
// ../src/logic/launchpath.ts): opened from Finder, the app's own PATH has
// neither `operad` nor `bun`. From source, by the bare name
// (capabilities.process.execute grants it): nsh looks it up itself, in the
// absolute folders of the host's PATH only, in order; empty and relative
// entries are passed over (see ../operad-path-check). nsh 0.11 gives a child
// no environment of its own.
//
// A release build carries the server (../src/logic/bundled.ts) and runs the
// copy its installer made, with that copy's Bun.
import { run } from "process";
import { prepareWith, runProgramWith, type BundledServer } from "../src/logic/bundled";
import { runOperadWith, type Runner } from "../src/logic/launchpath";
import type { CommandResult } from "../src/logic/service";
import { LAUNCH_PATH } from "./launchpath";

const runner: Runner = (command, given, options) => run(command, [...given], options);

let prepared: Promise<BundledServer> | undefined;
// The app says where its bundle's resources are (./ports.ts): this file is also
// compiled where the native module that knows is not (../operad-path-check).
let resourcesOf: () => Promise<string> | string = () => "";

export function findResourcesWith(find: () => Promise<string> | string): void {
  resourcesOf = find;
}

/** Makes the server the app carries ready, once for this run of the app; again after it failed. */
export function prepareServer(folder: string): Promise<BundledServer> {
  prepared ??= (async () => {
    const resources = await Promise.resolve(resourcesOf()).catch(() => "");
    const server = await prepareWith(runner, resources, folder);
    if (server.state === "failed") {
      console.log(`server: ${server.result.stderr.trim()}`);
      prepared = undefined;
    }
    return server;
  })();
  return prepared;
}

/** Runs `operad` with `args` in `folder`; undefined when it is not found. */
export async function runOperad(args: readonly string[], folder: string): Promise<CommandResult | undefined> {
  const server = await prepareServer(folder);
  if (server.state === "ready") return runProgramWith(runner, server.program, args, folder);
  if (server.state === "failed") return server.result;
  return runOperadWith(runner, args, folder, LAUNCH_PATH);
}
