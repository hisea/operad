import { afterAll, describe, expect, test } from "bun:test";
import { cleanupTempRoots } from "../support.ts";
import { post } from "./support.ts";
import { httpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

describe("who sent a task's instructions", () => {
  test("a queued task opened by a session names that session, one opened by the person names the person, and a reply has none, as in the chat", async () => {
    const f = await httpFixture();
    // The first task takes the queue's place; the next two wait.
    const running = (await f.api.openTask("alpha", { title: "one", text: "do one" })).id;
    const byPerson = (await f.api.openTask("alpha", { title: "two", text: "do two" })).id;
    const answer = await post(f.server.url, f.session, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "open_task", arguments: { project: "alpha", title: "three", text: "do three" } },
    });
    const bySession = String(((await answer.json()) as { result: { structuredContent: { task: string } } }).result.structuredContent.task);
    expect((await f.api.readTask(running)).state).toBe("working");
    expect((await f.api.readTask(bySession)).state).toBe("queued");

    const lead = await f.api.readTask(bySession);
    expect(lead.instructions).toEqual(["do three"]);
    expect(lead.instructionMessages).toEqual([
      expect.objectContaining({ from: "person", sender: { type: "session", id: "lead" }, time: expect.any(Number) }),
    ]);
    // The chat's own text for it: the opener's words and the brief after them, as the chat will show it.
    expect(lead.instructionMessages?.[0]?.text.startsWith("do three")).toBe(true);

    const mine = await f.api.readTask(byPerson);
    expect(mine.instructionMessages).toEqual([expect.objectContaining({ from: "person", time: expect.any(Number) })]);
    // The store keeps no sender for what the person wrote, as in the chat: a message without one is the person's.
    expect(mine.instructionMessages?.[0]?.sender).toBeUndefined();

    await f.api.sendMessage(bySession, { text: "and this" });
    const after = await f.api.readTask(bySession);
    expect(after.instructions).toEqual(["do three", "and this"]);
    expect(after.instructionMessages?.map((message) => [message.text.startsWith("do three") || message.text === "and this", message.sender?.type])).toEqual([
      [true, "session"],
      [true, undefined],
    ]);
    await f.stop();
  });

  test("it carries no token and no session secret", async () => {
    const f = await httpFixture();
    await f.api.openTask("alpha", { title: "one", text: "do one" });
    const queued = (await f.api.openTask("alpha", { title: "two", text: "do two" })).id;
    const text = JSON.stringify((await f.api.readTask(queued)).instructionMessages);
    expect(text).not.toContain(f.token);
    expect(text).not.toContain(f.session);
    expect(text).not.toContain("operad_");
    await f.stop();
  });
});
