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
