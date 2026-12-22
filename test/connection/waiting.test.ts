import { afterAll, describe, expect, test } from "bun:test";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { cleanupTempRoots } from "../support.ts";
import { chatEvent, follow, httpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

/** What a refused client call says. */
async function refusal(call: Promise<unknown>): Promise<OperadApiError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof OperadApiError) return error;
    throw error;
  }
  throw new Error("the request was not refused");
}

describe("messages that wait while a reply runs", () => {
  test("a message sent while a reply runs waits: the answer carries it as waiting and the chat lists it", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "begin" });
    const session = await f.adapter.session();
    const receipt = await f.api.sendMessage("bot-helper", { text: "and this" });
    expect(receipt).toMatchObject({ chat: "bot-helper", delivered: false, waiting: { text: "and this", from: "person" } });
    // An older client reads `message`: it has none, so it shows nothing until the message is sent.
    expect(receipt.message).toBeUndefined();
    expect(session.messages).toEqual([]);
    const chat = await f.api.readChat("bot-helper");
    expect(chat.messages.map((message) => message.text)).toEqual(["begin"]);
    expect(chat.waiting?.map((message) => message.text)).toEqual(["and this"]);
    session.text("done");
    session.end();
    await f.adapter.session();
    await f.stop();
  });

  test("a message with files waits too, and a project's chat does the same", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("project-alpha", { text: "begin" });
    await f.adapter.session();
    const upload = await f.api.uploadFile("project-alpha", new Blob(["data"]), { name: "n.txt" });
    const receipt = await f.api.sendMessage("project-alpha", { text: "see", uploads: [upload.id] });
    expect(receipt.waiting?.attachments.map((file) => file.name)).toEqual(["n.txt"]);
    expect((await f.api.readChat("project-alpha")).waiting).toHaveLength(1);
    await f.stop();
  });

  test("it can be changed, sent now or withdrawn, and an answer to each says what happened", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "begin" });
    const session = await f.adapter.session();
    const first = (await f.api.sendMessage("bot-helper", { text: "one" })).waiting;
    const second = (await f.api.sendMessage("bot-helper", { text: "two" })).waiting;
    const third = (await f.api.sendMessage("bot-helper", { text: "three" })).waiting;
    if (first === undefined || second === undefined || third === undefined) throw new Error("not waiting");
    const changed = await f.api.changeWaiting("bot-helper", first.id, { text: "one, better" });
    expect(changed.text).toBe("one, better");
    const sent = await f.api.sendWaiting("bot-helper", second.id);
    expect(sent).toMatchObject({ chat: "bot-helper", sent: true, message: { id: second.id } });
    expect(session.messages).toEqual(["two"]);
    expect((await f.api.withdrawWaiting("bot-helper", third.id)).id).toBe(third.id);
    const chat = await f.api.readChat("bot-helper");
    expect(chat.waiting?.map((message) => message.text)).toEqual(["one, better"]);
    expect(chat.messages.map((message) => message.text)).toEqual(["begin", "two"]);
    await f.stop();
  });

  test("where the agent cannot take it now, the answer says sent false and it stays waiting", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "begin" });
    const session = await f.adapter.session();
    // This agent takes no message while it runs.
    session.sendMessage = () => Promise.resolve(false);
    const held = (await f.api.sendMessage("bot-helper", { text: "sooner" })).waiting;
    if (held === undefined) throw new Error("not waiting");
    const answer = await f.api.sendWaiting("bot-helper", held.id);
    expect(answer).toMatchObject({ chat: "bot-helper", sent: false, message: { id: held.id, text: "sooner" } });
    expect((await f.api.readChat("bot-helper")).waiting?.map((message) => message.text)).toEqual(["sooner"]);
    await f.stop();
  });

  test("a message that is gone, sent or withdrawn is refused plainly, and a task's chat has none", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "begin" });
    await f.adapter.session();
    const gone = (await f.api.sendMessage("bot-helper", { text: "gone" })).waiting;
    const kept = (await f.api.sendMessage("bot-helper", { text: "kept" })).waiting;
    if (gone === undefined || kept === undefined) throw new Error("not waiting");
    await f.api.withdrawWaiting("bot-helper", gone.id);
    expect(await refusal(f.api.changeWaiting("bot-helper", gone.id, { text: "x" }))).toMatchObject({ status: 409, message: "the message was withdrawn already" });
    expect(await refusal(f.api.withdrawWaiting("bot-helper", gone.id))).toMatchObject({ status: 409 });
    await f.api.sendWaiting("bot-helper", kept.id);
    expect(await refusal(f.api.withdrawWaiting("bot-helper", kept.id))).toMatchObject({ status: 409, message: "the message was sent already" });
    expect((await refusal(f.api.sendWaiting("bot-helper", "m-nothing"))).status).toBe(404);
    expect((await refusal(f.api.changeWaiting("bot-helper", "m-nothing", { text: "x" }))).status).toBe(404);
    const task = (await f.api.openTask("alpha", { title: "t", text: "do t" })).id;
    expect((await refusal(f.api.withdrawWaiting(task, "m-1"))).status).toBe(409);
    await f.stop();
  });

  test("two clients show the same: the chat read and the events that ask for waiting messages agree", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "begin" });
    await f.adapter.session();
    const watcher = await follow(f, "bot-helper", undefined, ["waiting"]);
    const held = (await f.api.sendMessage("bot-helper", { text: "hello" })).waiting;
    if (held === undefined) throw new Error("not waiting");
    const added = await watcher.until((event) => event.type === "waiting");
    expect(added.data).toMatchObject({ type: "waiting", message: { id: held.id, text: "hello" } });
    await f.api.changeWaiting("bot-helper", held.id, { text: "hello again" });
    expect((await watcher.until((event) => event.type === "waiting-edit")).data).toEqual({ type: "waiting-edit", message: held.id, text: "hello again" });
    await f.api.withdrawWaiting("bot-helper", held.id);
    expect((await watcher.until((event) => event.type === "waiting-end")).data).toEqual({ type: "waiting-end", message: held.id, reason: "withdrawn" });
    watcher.close();
    await f.stop();
  });

  test("a waiting message that took the request for a new session says so, as the message that began it does once sent", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "begin" });
    const session = await f.adapter.session();
    f.chats.startNewSession("bot-helper");
    const fresh = (await f.api.sendMessage("bot-helper", { text: "starts it" })).waiting;
    const plain = (await f.api.sendMessage("bot-helper", { text: "does not" })).waiting;
    if (fresh === undefined || plain === undefined) throw new Error("not waiting");
    expect(fresh.newSession).toBe(true);
    expect(plain.newSession).toBeUndefined();
    // The request is taken: the chat no longer says the next message starts a session.
    const chat = await f.api.readChat("bot-helper");
    expect(chat.newSession).toBeUndefined();
    expect(chat.waiting?.map((message) => [message.text, message.newSession])).toEqual([
      ["starts it", true],
      ["does not", undefined],
    ]);
    const sent = await f.api.sendWaiting("bot-helper", fresh.id);
    expect(sent.message.newSession).toBe(true);
    const after = await f.api.readChat("bot-helper");
    expect(after.messages.map((message) => [message.text, message.newSession])).toEqual([
      ["begin", undefined],
      ["starts it", true],
    ]);
    session.end();
    await f.stop();
  });

  test("a client that does not ask for waiting messages sees its message once, when it is sent", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "begin" });
    const session = await f.adapter.session();
    const older = await follow(f, "bot-helper");
    await f.api.sendMessage("bot-helper", { text: "later" });
    session.text("answer");
    session.end();
    const next = await f.adapter.session();
    next.text("done");
    next.end();
    await chatEvent(f, "bot-helper", "message", 4);
    const seen: string[] = [];
    for (;;) {
      const event = await older.next();
      if (event === undefined) break;
      seen.push(event.data.type === "message" ? `${event.data.message.from}: ${event.data.message.text}` : event.data.type);
      if (seen.filter((line) => line.startsWith("agent")).length === 2) break;
    }
    older.close();
    expect(seen.filter((line) => line.startsWith("person"))).toEqual(["person: begin", "person: later"]);
    expect(seen.some((line) => line.startsWith("waiting"))).toBe(false);
    await f.stop();
  });
});

describe("a round that waits for a place", () => {
  test("the chat's read says so, and its stream tells a client that asks, at the connect and at each change", async () => {
    const f = await httpFixture();
    const server = { sender: { type: "server" } } as const;
    // The agent has one place: the project's chat holds it with a round of the server's.
    await f.api.sendMessage("project-alpha", { text: "begin" });
    (await f.adapter.session()).end();
    await f.chats.run("project-alpha");
    await f.api.sendMessage("bot-helper", { text: "begin" });
    (await f.adapter.session()).end();
    await f.chats.run("bot-helper");
    expect((await f.api.readChat("bot-helper")).waitsForPlace).toBe(false);
    await f.chats.post("project-alpha", { text: "a task is done" }, server);
    const holding = f.chats.run("project-alpha");
    const held = await f.adapter.session();

    const asks = await follow(f, "bot-helper", undefined, ["waiting", "place"]);
    expect((await asks.until((event) => event.type === "place")).data).toEqual({ type: "place", waits: false, runs: false });
    await f.chats.post("bot-helper", { text: "another is done" }, server);
    const round = f.chats.run("bot-helper");
    const told = await asks.until((event) => event.type === "place");
    expect(told.data).toEqual({ type: "place", waits: true, runs: false });
    expect(told.id).toBeUndefined();
    expect((await f.api.readChat("bot-helper")).waitsForPlace).toBe(true);
    // Who connects now is told at once; a client from before the state, which would not know the event, never is.
    const late = await follow(f, "bot-helper", undefined, ["place"]);
    expect((await late.until((event) => event.type === "place")).data).toMatchObject({ waits: true });
    const older = await follow(f, "bot-helper", undefined, ["waiting"]);

    held.end();
    await holding;
    const session = await f.adapter.session();
    expect((await asks.until((event) => event.type === "place")).data).toEqual({ type: "place", waits: false, runs: true });
    session.text("noted");
    session.end();
    await round;
    const seen: string[] = [];
    await older.until((event) => {
      seen.push(event.type);
      return event.type === "message" && event.message.text === "noted";
    });
    expect(seen).not.toContain("place");
    for (const stream of [asks, late, older]) stream.close();
    await f.stop();
  });

  test("a person's message in the chat of a project or a bot never waits, whatever runs", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("project-alpha", { text: "begin" });
    await f.adapter.session();
    await f.api.sendMessage("bot-helper", { text: "hello" });
    const session = await f.adapter.session();
    expect(session.request.prompt).toContain("hello");
    expect((await f.api.readChat("bot-helper")).waitsForPlace).toBe(false);
    await f.stop();
  });
});
