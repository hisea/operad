/** The MCP tools over the runner: a task's chat id is its task id. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createSessionToken, startMcpServer } from "../../src/index.ts";
import { listen, ok, type Fixture } from "../connection/support.ts";
import { commitFile, makeProject, openWorld } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

describe("MCP over running tasks", () => {
  test("opens a task with no checks, reads and replies to its chat, hears it, reviews and accepts it", async () => {
    const root = await tempRoot();
    makeProject(join(root, "p"), { openerMayAccept: true });
    const w = openWorld({ root });
    const server = startMcpServer({ store: w.store, chats: w.runner.chats, projects: w.runner.served });
    const { token } = createSessionToken(w.store, { session: "lead", projects: ["p"] });
    const client = { server, token } as unknown as Fixture;
    const events = await listen(client);

    const receipt = await ok(client, "open_task", { project: "p", title: "one", text: "do one" });
    const task = String(receipt.task);
    const session = await w.adapter.session();

    await ok(client, "reply_to_task", { task, text: "also two" });
    await w.reach(task, (now) => now.messages.at(-1)?.delivered === true);
    expect(session.messages).toEqual(["also two"]);
    const read = await ok(client, "read_task", { task });
    expect((read.chat as { text: string }[]).map((message) => message.text)).toContain("also two");

    commitFile(session.request.cwd, "doc.md");
    session.text("Written.");
    session.end("done");
    const waiting = await events.next();
    expect(waiting?.meta).toMatchObject({ id: task, reason: "waiting" });
    expect(waiting?.content).toContain("Written.");

    const review = await ok(client, "open_review", { task, text: "look" });
    const reader = await w.adapter.session();
    expect(reader.request.cwd).toBe(session.request.cwd);
    expect(reader.request.access.readOnly).toBeUndefined();
    reader.text("Fine.");
    reader.end("done");
    await w.reach(String(review.task), (found) => found.state === "done");

    await ok(client, "accept_task", { task });
    await w.reach(task, (found) => found.state === "done");

    events.close();
    await server.stop();
    await w.runner.stop();
  });
});
