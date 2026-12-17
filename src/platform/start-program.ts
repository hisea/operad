/**
 * Starts one interactive program with stdin and stdout pipes and stderr
 * ignored: at most three stdio entries. On Windows the platform launcher puts
 * the program in a job of its own before it starts; elsewhere it leads a group
 * of its own, so stopping the group reaches what it started.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { hiddenWindowOptions } from "./detached.ts";
import type { JobKernel } from "./job-object.ts";
import { startWindowsProgram } from "./windows-run.ts";

export interface StartProgramOptions {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv | undefined;
  /** The system this run is for; a test can ask for the Windows path. */
  readonly platform?: NodeJS.Platform | undefined;
  /** The kernel32 calls a Windows run uses; a test supplies a fake. */
  readonly jobKernel?: JobKernel | undefined;
  /** The launcher a Windows run starts; a test supplies its own. */
  readonly launcherPath?: string | undefined;
  /** Where a warning goes when Windows cannot make the tree's job. */
  readonly warn?: ((message: string) => void) | undefined;
}

/** Starts a program whose stdin and stdout the caller owns, with stderr ignored. */
export function startProgram(options: StartProgramOptions): ChildProcess {
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    return startWindowsProgram({
      program: options.program,
      args: options.args,
      cwd: options.cwd,
      env: options.env ?? process.env,
      ...(options.jobKernel === undefined ? {} : { kernel: options.jobKernel }),
      ...(options.launcherPath === undefined ? {} : { launcherPath: options.launcherPath }),
      ...(options.warn === undefined ? {} : { warn: options.warn }),
    }).child;
  }
  return spawn(options.program, [...options.args], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "ignore"],
    detached: true,
    ...hiddenWindowOptions(platform),
  });
}
