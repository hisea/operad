/**
 * The agent named `fake` in a home's agents settings: it commits one file in
 * the task's folder, says it is written and ends. For checking a server end to
 * end where no real agent is wanted.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  FakeAdapter,
  type AgentResumeRequest,
  type AgentSession,
  type AgentStartRequest,
} from "../agents/index.ts";

function isGitWorktree(folder: string): boolean {
  const done = Bun.spawnSync({
    cmd: ["git", "-C", folder, "rev-parse", "--is-inside-work-tree"],
    stdout: "ignore",
    stderr: "ignore",
  });
  return done.exitCode === 0;
}

function commitFile(folder: string, file: string): void {
  if (!isGitWorktree(folder)) return;
  writeFileSync(join(folder, file), "work\n");
  const git = (args: readonly string[]): void => {
    const done = Bun.spawnSync({
      cmd: ["git", "-C", folder, "-c", "user.name=fake", "-c", "user.email=fake@example.com", ...args],
      stdout: "ignore",
      stderr: "pipe",
    });
    if (done.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr.toString()}`);
  };
  git(["add", file]);
  git(["commit", "-qm", file]);
}

export class ScriptedFakeAdapter extends FakeAdapter {
  constructor() {
    super("fake");
  }

  private play(session: AgentSession, folder: string): AgentSession {
    const made = this.lastSession;
    if (made !== undefined) {
      commitFile(folder, `fake-${made.id}.md`);
      made.text("Written.");
      made.end("done");
    }
    return session;
  }

  override async start(request: AgentStartRequest): Promise<AgentSession> {
    return this.play(await super.start(request), request.cwd);
  }

  override async resume(request: AgentResumeRequest): Promise<AgentSession> {
    return this.play(await super.resume(request), request.cwd);
  }
}
