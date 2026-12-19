/**
 * Measures one serve start on a home shaped like the owner's: 320 tasks (most
 * done, some closed), 277 chats with 30 messages each, and 110 git work trees
 * under the project's `.operad-worktrees/` folder. The server writes its own
 * start lines; this script prints them and the elapsed start time.
 *
 * Run: bun scripts/measure/start-owner.ts [chats]
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultAccess } from "../../src/agents/index.ts";
import { openChats } from "../../src/chats/chats.ts";
import {
  CHAT_OBJECT_TYPE,
  MESSAGE_FACT,
} from "../../src/chats/types.ts";
import { encodeChatMeta, messageFactPayload } from "../../src/chats/persistence.ts";
import { startServe } from "../../src/cli/serve.ts";
import { makeAdapter } from "../../src/cli/adapters.ts";
import { openProjects } from "../../src/projects/index.ts";
import { openStore } from "../../src/store/index.ts";

const TASKS = 320;
const DONE_TASKS = 304;
const CHATS = Number(process.argv[2] ?? "277");
if (!Number.isInteger(CHATS) || CHATS < 0) {
  throw new Error(`the chat count must be a whole number of 0 or more, not "${process.argv[2]}"`);
}
const MESSAGES_PER_CHAT = 30;
const MESSAGE_CHARS = 3500;
const WORKTREES = 110;

function git(cwd: string, args: readonly string[]): string {
  const result = Bun.spawnSync({
    cmd: ["git", "-C", cwd, ...args],
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "measure",
      GIT_AUTHOR_EMAIL: "measure@example.com",
      GIT_COMMITTER_NAME: "measure",
      GIT_COMMITTER_EMAIL: "measure@example.com",
    },
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "operad-owner-start-"));
  try {
    const home = join(root, "home");
    const repo = join(root, "repo");
    mkdirSync(home, { recursive: true });
    mkdirSync(join(repo, ".operad"), { recursive: true });
    git(repo, ["init", "-q", "-b", "main"]);
    writeFileSync(join(repo, ".gitignore"), ".operad/\n.operad-worktrees/\n");
    writeFileSync(
      join(repo, ".operad", "project.json"),
      JSON.stringify({
        remote: null,
        queues: { default: { agents: ["fake"], places: 1 } },
        defaultQueue: "default",
        doneBy: "accept",
      }),
    );
    writeFileSync(join(repo, "a.txt"), "a\n");
    git(repo, ["add", ".gitignore", "a.txt"]);
    git(repo, ["commit", "-qm", "start"]);
    writeFileSync(
      join(home, "projects.json"),
      JSON.stringify({ projects: { p: { path: repo } } }),
    );
    writeFileSync(
      join(home, "agents.json"),
      JSON.stringify({ agents: { fake: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } } }),
    );

    const store = openStore({ path: join(home, "store.sqlite") });
    try {
      const project = openProjects({ store, projectPath: repo, home });
      const ids: string[] = [];
      for (let index = 0; index < TASKS; index += 1) {
        const task = project.openTask({
          owner: { type: "project", id: "p" },
          opener: { type: "chat", id: "c" },
          title: `Task ${index + 1}`,
          message: `Task ${index + 1}\n${"brief ".repeat(20)}`,
        });
        ids.push(task.id);
        store.update(
          "task",
          task.id,
          (data) => {
            const { step: _step, reason: _reason, ...rest } = data;
            return {
              ...rest,
              state: index < DONE_TASKS ? "done" : "closed",
              accepted: true,
              head: 1,
              checked: 1,
              merged: 1,
              prepareRun: 1,
            };
          },
          "measure:seed",
        );
      }
      for (const id of ids.slice(0, WORKTREES)) {
        git(repo, [
          "worktree",
          "add",
          "-q",
          "-b",
          `work/${id}`,
          join(repo, ".operad-worktrees", id),
          "main",
        ]);
      }
      const chats = openChats({
        store,
        adapters: [makeAdapter("fake")],
        clock: () => 1,
      });
      const text = "x".repeat(MESSAGE_CHARS);
      for (let chat = 0; chat < CHATS; chat += 1) {
        const id = `chat-${chat + 1}`;
        chats.open({ id, agent: "fake", folder: repo, access: defaultAccess() });
        const facts = [];
        for (let message = 0; message < MESSAGES_PER_CHAT; message += 1) {
          facts.push({
            kind: MESSAGE_FACT,
            payload: messageFactPayload({
              id: `m-${chat + 1}-${message + 1}`,
              role: message % 2 === 0 ? "person" : "agent",
              text,
              attachments: [],
            }),
            cause: "measure:seed",
            object: { type: CHAT_OBJECT_TYPE, id },
          });
        }
        store.append(facts);
      }
    } finally {
      store.close();
    }

    const storeBytes = statSync(join(home, "store.sqlite")).size;
    process.stdout.write(`store: ${(storeBytes / 1024 / 1024).toFixed(1)} MB\n`);
    const lines: string[] = [];
    const started = performance.now();
    const running = await startServe({
      home,
      port: 0,
      clock: () => performance.now(),
      log: (line) => {
        lines.push(line);
      },
    });
    const elapsed = performance.now() - started;
    try {
      process.stdout.write(`start: ${elapsed.toFixed(1)} ms\n`);
      for (const line of lines) process.stdout.write(`${line}\n`);
    } finally {
      await running.stop();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

await main();
