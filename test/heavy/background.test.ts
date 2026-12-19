/** In auto mode a background task asks nothing: its refused command adds no question to the inbox. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ClaudeAdapter,
  createSessionToken,
  openRunner,
  openStore,
  startMcpServer,
} from "../../src/index.ts";
import { assistant, fakeSpawn, result, SESSION, systemInit } from "../agents/claude/fake-claude.ts";
import { listen, ok, type Fixture } from "../connection/support.ts";
import { hookTaskSaves, makeProject, until } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

function writeHome(home: string, folder: string, agents: Record<string, unknown>): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: folder } } }));
  writeFileSync(join(home, "agents.json"), JSON.stringify(agents));
}

describe("a background run", () => {
  test("refuses a call that would ask and adds no question to list_inbox", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    makeProject(folder, {
      checks: ["true"],
      doneBy: "checks",
      access: { askCommands: ["git push"] },
    });
    const record = join(root, "record.jsonl");
    const adapter = new ClaudeAdapter({
      env: { ...process.env },
      spawnClaudeCodeProcess: fakeSpawn(
        {
          steps: [
            { say: systemInit(SESSION, undefined, "auto") },
            {
              hook: "PreToolUse",
              toolName: "Bash",
              toolUseId: "b1",
              input: { command: "git push origin main" },
            },
            {
              ask: {
                toolName: "Bash",
                toolUseId: "b1",
                input: { command: "git push origin main" },
              },
            },
            { say: assistant("m1", "I could not push.") },
            { say: result() },
          ],
        },
        record,
        () => undefined,
      ),
    });
    const store = openStore({ path: join(root, "store.sqlite") });
    hookTaskSaves(store);
    const home = join(root, "home");
    const agents = {
      agents: { claude: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } },
    };
    writeHome(home, folder, agents);
    const runner = openRunner({
      store,
      adapters: [adapter],
      agents,
      projects: [{ id: "p", path: folder }],
      home,
    });
    const server = startMcpServer({
      store,
      chats: runner.chats,
      projects: runner.served,
    });
    const { token } = createSessionToken(store, { session: "lead", projects: ["p"] });
    const client = { server, token } as unknown as Fixture;
    try {
      const receipt = await ok(client, "open_task", {
        project: "p",
        title: "one",
        text: "do one",
      });
      const taskId = String(receipt.task);
      await until(store, () => runner.tasks.get(taskId), (task) => task.state !== "working");
      const inbox = await ok(client, "list_inbox");
      const items = Array.isArray(inbox["inbox"])
        ? (inbox["inbox"] as Array<Record<string, unknown>>)
        : [];
      expect(items.filter((item) => "question" in item)).toEqual([]);
      expect(await runner.chats.pending(taskId)).toEqual([]);
      const lines = existsSync(record)
        ? readFileSync(record, "utf8")
            .split("\n")
            .filter((line) => line.length > 0)
            .map((line) => JSON.parse(line) as Record<string, unknown>)
        : [];
      const ask = lines.find((entry) => "askReply" in entry)?.["answer"] as
        | { readonly behavior?: unknown; readonly message?: unknown }
        | undefined;
      expect(ask?.behavior).toBe("deny");
      expect(String(ask?.message)).toContain('askCommands rule "git push"');
      expect(String(ask?.message)).not.toContain("\n");
    } finally {
      await server.stop();
      await runner.stop();
      store.close();
    }
  });

  test("when claude reported default, an asked call waits in the inbox for answer_question", async () => {
    for (const allow of [true, false]) {
      const root = await tempRoot();
      const folder = join(root, "p");
      makeProject(folder, {
        checks: ["true"],
        doneBy: "checks",
        access: { askCommands: ["git push"] },
      });
      const record = join(root, "record.jsonl");
      const adapter = new ClaudeAdapter({
        env: { ...process.env },
        spawnClaudeCodeProcess: fakeSpawn(
          {
            steps: [
              { say: systemInit(SESSION, undefined, "default") },
              {
                hook: "PreToolUse",
                toolName: "Bash",
                toolUseId: "b1",
                input: { command: "git push origin main" },
              },
              {
                ask: {
                  toolName: "Bash",
                  toolUseId: "b1",
                  input: { command: "git push origin main" },
                },
              },
              { say: assistant("m1", allow ? "I pushed." : "I did not push.") },
              { say: result() },
            ],
          },
          record,
          () => undefined,
        ),
      });
      const store = openStore({ path: join(root, "store.sqlite") });
      hookTaskSaves(store);
      const home = join(root, "home");
      const agents = {
        agents: { claude: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } },
      };
      writeHome(home, folder, agents);
      const runner = openRunner({
        store,
        adapters: [adapter],
        agents,
        projects: [{ id: "p", path: folder }],
        home,
      });
      const server = startMcpServer({
        store,
        chats: runner.chats,
        projects: runner.served,
      });
      const { token } = createSessionToken(store, { session: "lead", projects: ["p"] });
      const client = { server, token } as unknown as Fixture;
      let stream: Awaited<ReturnType<typeof listen>> | undefined;
      try {
        stream = await listen(client);
        const receipt = await ok(client, "open_task", {
          project: "p",
          title: "one",
          text: "do one",
        });
        const taskId = String(receipt.task);
        const waiting = await stream.next();
        expect(waiting?.content).toContain("git push origin main");
        expect(waiting?.meta).toEqual({
          id: taskId,
          project: "p",
          state: "working",
          reason: "waiting",
        });
        const inbox = await ok(client, "list_inbox");
        const items = Array.isArray(inbox["inbox"])
          ? (inbox["inbox"] as Array<Record<string, unknown>>)
          : [];
        const item = items.find((entry) => entry["task"] === taskId);
        expect(item).toMatchObject({
          task: taskId,
          project: "p",
          title: "one",
          state: "working",
          step: "work",
          waits_for: "person",
        });
        expect(String(item?.["question"])).toContain("git push origin main");
        const questionId = String(item?.["question_id"]);
        expect(questionId.length).toBeGreaterThan(0);
        expect(await ok(client, "answer_question", {
          task: taskId,
          question: questionId,
          allow,
        })).toMatchObject({ task: taskId, question: questionId, answered: true });
        const task = await until(store, () => runner.tasks.get(taskId), (current) => current.state !== "working");
        expect(task.state).toBe("done");
        const lines = existsSync(record)
          ? readFileSync(record, "utf8")
              .split("\n")
              .filter((line) => line.length > 0)
              .map((line) => JSON.parse(line) as Record<string, unknown>)
          : [];
        const ask = lines.find((entry) => "askReply" in entry)?.["answer"] as
          | { readonly behavior?: unknown; readonly message?: unknown }
          | undefined;
        expect(ask?.behavior).toBe(allow ? "allow" : "deny");
        expect(String(ask?.message ?? "")).not.toContain("\n");
      } finally {
        stream?.close();
        await server.stop();
        await runner.stop();
        store.close();
      }
    }
  });
});
