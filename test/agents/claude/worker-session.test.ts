import { expect, test } from "bun:test";
import { runWorker, type WorkerIo } from "../../../src/agents/claude/worker.ts";
import { fakeSpawn, SESSION, systemInit } from "./fake-claude.ts";

test("the claude worker writes its session id as soon as claude reports it", async () => {
  const lines: Array<Record<string, unknown>> = [];
  const controller = new AbortController();
  const io: WorkerIo = {
    line: (line) => {
      const record = line as Record<string, unknown>;
      lines.push(record);
      if (record["type"] === "session") controller.abort();
    },
    log: () => undefined,
  };
  await runWorker(
    { prompt: "hello", cwd: process.cwd() },
    io,
    controller.signal,
    { spawnClaudeCodeProcess: fakeSpawn({ steps: [{ say: systemInit() }, { hang: true }] }) },
  );
  const session = lines.find((line) => line["type"] === "session");
  expect(session).toMatchObject({ type: "session", sessionId: SESSION });
});

test("no SDK load happens when claude is not on the machine", async () => {
  const lines: Array<Record<string, unknown>> = [];
  const io: WorkerIo = {
    line: (line) => lines.push(line as Record<string, unknown>),
    log: () => undefined,
  };
  let loads = 0;
  const code = await runWorker(
    { prompt: "hello", cwd: process.cwd(), command: "operad-test-missing-claude-command" },
    io,
    new AbortController().signal,
    {
      loadSdk: () => {
        loads += 1;
        return Promise.reject(new Error("must not load"));
      },
    },
  );
  expect(code).toBe(1);
  expect(loads).toBe(0);
  expect(lines[0]).toMatchObject({ type: "result", result: "failed", reason: "model_error" });
});

test("a failed SDK load ends the run in one clear line", async () => {
  const lines: Array<Record<string, unknown>> = [];
  const io: WorkerIo = {
    line: (line) => lines.push(line as Record<string, unknown>),
    log: () => undefined,
  };
  const line = "claude could not be started: its files could not be downloaded: offline";
  const code = await runWorker(
    { prompt: "hello", cwd: process.cwd() },
    io,
    new AbortController().signal,
    {
      spawnClaudeCodeProcess: fakeSpawn({ steps: [] }),
      loadSdk: () => Promise.reject(new Error(line)),
    },
  );
  expect(code).toBe(1);
  expect(lines).toEqual([
    expect.objectContaining({ type: "result", result: "failed", reason: "model_error", message: line }),
  ]);
  expect(String(lines[0]?.["message"])).not.toContain("\n");
});
