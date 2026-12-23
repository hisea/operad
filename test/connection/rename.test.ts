import { afterAll, describe, expect, test } from "bun:test";
import { createSessionToken } from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { call, fixture, listen, ok, open, post, runningChat } from "./support.ts";

afterAll(cleanupTempRoots);

describe("renaming a task", () => {
  test("changes the title seen by list_tasks and read_task", async () => {
    const f = await fixture();
    const task = await open(f, "old title");
    expect(await ok(f, "rename_task", { task, title: "  new title  " })).toEqual({
      task,
      title: "new title",
    });
    expect((await ok(f, "list_tasks")).tasks).toEqual([
      { task, project: "alpha", title: "new title", queue: "default", state: "working", step: "work" },
    ]);
    expect(await ok(f, "read_task", { task })).toMatchObject({
      task,
      title: "new title",
      state: "working",
      step: "work",
    });
    await f.stop();
  });

  test("a title longer than 120 characters is accepted and can be renamed", async () => {
    const f = await fixture();
    const longTitle = "x".repeat(200);
    const task = await open(f, longTitle);
    expect((await ok(f, "read_task", { task })).title).toBe(longTitle);
    const renamedTitle = "y".repeat(200);
    expect(await ok(f, "rename_task", { task, title: renamedTitle })).toEqual({
      task,
      title: renamedTitle,
    });
    expect((await ok(f, "read_task", { task })).title).toBe(renamedTitle);
    await f.stop();
  });

  test("an empty title is refused", async () => {
    const f = await fixture();
    const task = await open(f, "old title");
    await expect(call(f, "rename_task", { task, title: "" })).rejects.toThrow(
      'argument "title" must be a non-empty string',
    );
    expect(f.alpha.tasks.get(task)?.title).toBe("old title");
    await f.stop();
  });

  test("another session in the project may rename a task", async () => {
    const f = await fixture();
    const task = await open(f, "old title");
    const other = createSessionToken(f.store, { session: "other", projects: ["alpha"] }).token;
    expect(await ok(f, "rename_task", { task, title: "new title" }, other)).toEqual({
      task,
      title: "new title",
    });
    expect(f.alpha.tasks.get(task)?.title).toBe("new title");
    await f.stop();
  });

  test("a done task can be renamed", async () => {
    const f = await fixture();
    const task = await open(f, "old title");
    f.alpha.tasks.finishWork(task);
    f.alpha.tasks.checkPassed(task);
    f.alpha.tasks.accept(task, "person");
    f.alpha.tasks.completeMerge(task);
    expect(f.alpha.tasks.get(task)?.state).toBe("done");
    expect(await ok(f, "rename_task", { task, title: "done title" })).toEqual({
      task,
      title: "done title",
    });
    const read = await ok(f, "read_task", { task });
    expect(read).toMatchObject({ task, title: "done title", state: "done" });
    await f.stop();
  });

  test("a closed task can be renamed", async () => {
    const f = await fixture();
    const task = await open(f, "old title");
    await ok(f, "close_task", { task });
    expect(await ok(f, "rename_task", { task, title: "closed title" })).toEqual({
      task,
      title: "closed title",
    });
    const read = await ok(f, "read_task", { task });
    expect(read).toMatchObject({ task, title: "closed title", state: "closed" });
    await f.stop();
  });

  test("an event sent afterwards uses the new title", async () => {
    const f = await fixture();
    const stream = await listen(f);
    const task = await open(f, "old title");
    await ok(f, "rename_task", { task, title: "new title" });
    f.alpha.tasks.finishWork(task);
    f.alpha.tasks.checkPassed(task);
    expect((await stream.next())?.content).toContain(`${task} "new title" is pending`);
    stream.close();
    await f.stop();
  });

  test("state, rules and chat are unchanged and the running session is not reached", async () => {
    const f = await fixture();
    const task = await open(f, "old title");
    const { session, round } = await runningChat(f, task);
    const beforeTask = f.alpha.tasks.get(task);
    if (beforeTask === undefined) throw new Error("task missing");
    const beforeChat = await f.chats.messages(task);
    expect(await ok(f, "report_on_task", { task, text: "progress" })).toMatchObject({
      task,
      state: "working",
    });
    const withReport = f.alpha.tasks.get(task);
    const chatBeforeRename = await f.chats.messages(task);
    expect(await ok(f, "rename_task", { task, title: "new title" })).toEqual({
      task,
      title: "new title",
    });
    const afterTask = f.alpha.tasks.get(task);
    if (withReport === undefined || afterTask === undefined) throw new Error("task missing");
    expect(afterTask).toEqual({ ...withReport, title: "new title", updatedAt: afterTask.updatedAt });
    expect(afterTask.state).toBe(beforeTask.state);
    expect(afterTask.step).toBe(beforeTask.step);
    expect(afterTask.rules).toEqual(beforeTask.rules);
    expect(afterTask.messages).toEqual(beforeTask.messages);
    expect(await f.chats.messages(task)).toEqual(chatBeforeRename);
    expect(chatBeforeRename).toEqual(beforeChat);
    expect(session.messages).toEqual([]);
    expect(f.adapter.sessions).toHaveLength(1);
    session.end("done");
    await round;
    await f.stop();
  });

  test("the MCP server lists the tool with its schema", async () => {
    const f = await fixture();
    const response = await post(f.server.url, f.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    const body = (await response.json()) as {
      result: { tools: { name: string; description: string; inputSchema: unknown }[] };
    };
    expect(body.result.tools.find((tool) => tool.name === "rename_task")).toEqual({
      name: "rename_task",
      description: "Change a task's title without changing its state, rules or chat.",
      inputSchema: {
        type: "object",
        properties: {
          task: { type: "string", description: "The task id." },
          title: { type: "string", description: "The new title." },
        },
        required: ["task", "title"],
        additionalProperties: false,
      },
    });
    await f.stop();
  });
});
