import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { MAX_UPLOAD_BYTES, UPLOAD_TTL_MS, openChats } from "../../src/chats/index.ts";
import { UPLOAD_STALL_MS } from "../../src/connection/resources.ts";
import { messageFactPayload } from "../../src/chats/persistence.ts";
import { MESSAGE_FACT, CHAT_OBJECT_TYPE } from "../../src/chats/types.ts";
import { revokeClientToken, createClientToken } from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { chatEvent, httpFixture, outputReaches, raw, type HttpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

const bytesOf = (text: string): Blob => new Blob([text]);
const zeros = (size: number): Blob => new Blob([new Uint8Array(size)]);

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

/** Sends a file as a raw request, for what the client does not shape: a token, a claimed type, a stream. */
function rawUpload(f: HttpFixture, chat: string, name: string, body: RequestInit["body"], headers: Record<string, string> = {}, token = f.token): Promise<Response> {
  // A streamed body must be marked half-duplex.
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, ...headers },
    body,
    duplex: "half",
  };
  return fetch(`${f.server.origin}/v1/chats/${chat}/uploads?name=${encodeURIComponent(name)}`, init);
}

/** A body that never ends: it counts the bytes taken from it, and may send nothing after a first piece. */
function endless(piece: number, stallAfterFirst = false): { stream: ReadableStream<Uint8Array>; taken: () => number } {
  let bytes = 0;
  const chunk = new Uint8Array(piece);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (stallAfterFirst && bytes > 0) return new Promise<void>(() => undefined);
      bytes += piece;
      controller.enqueue(chunk);
      return undefined;
    },
  });
  return { stream, taken: () => bytes };
}

function uploadsOnDisk(f: HttpFixture): string[] {
  const folder = join(f.attachmentsDir, ".uploads");
  return existsSync(folder) ? readdirSync(folder) : [];
}

describe("stopping a reply", () => {
  test("ends the reply that runs, keeps what it wrote, and the next message starts a reply as usual", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "write a lot" });
    await f.adapter.session();
    f.adapter.lastSession?.text("half of it");
    await outputReaches(f, "bot-helper", "half of it");
    const stopped = await f.api.stopChat("bot-helper");
    expect(stopped).toEqual({ chat: "bot-helper", stopped: true });
    const chat = await f.api.readChat("bot-helper");
    expect(chat.messages.map((message) => [message.from, message.text])).toEqual([
      ["person", "write a lot"],
      ["agent", "half of it"],
    ]);
    await f.api.sendMessage("bot-helper", { text: "go on" });
    const next = await f.adapter.session();
    expect(next.request.prompt).toContain("go on");
    next.text("the rest");
    next.end();
    await chatEvent(f, "bot-helper", "message", 4);
    expect((await f.api.readChat("bot-helper")).messages.at(-1)?.text).toBe("the rest");
    await f.stop();
  });

  test("a chat answers that a reply runs only while one does or is about to", async () => {
    const f = await httpFixture();
    expect(await f.chats.running("bot-helper")).toBe(false);
    await f.api.sendMessage("bot-helper", { text: "hi" });
    const session = await f.adapter.session();
    expect(await f.chats.running("bot-helper")).toBe(true);
    session.text("done");
    session.end();
    await chatEvent(f, "bot-helper", "message", 2);
    // A round asked for with nothing left to answer is no reply running, though its drain exists for a moment.
    const idle = f.chats.run("bot-helper");
    expect(await f.chats.running("bot-helper")).toBe(false);
    await idle;
    await f.stop();
  });

  test("a project's chat stops too", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("project-alpha", { text: "hello" });
    await f.adapter.session();
    f.adapter.lastSession?.text("so far");
    await outputReaches(f, "project-alpha", "so far");
    expect(await f.api.stopChat("project-alpha")).toEqual({ chat: "project-alpha", stopped: true });
    expect((await f.api.readChat("project-alpha")).messages.at(-1)?.text).toBe("so far");
    await f.stop();
  });

  test("stopping when nothing runs is no error, before the chat begins and after a reply ended", async () => {
    const f = await httpFixture();
    expect(await f.api.stopChat("bot-helper")).toEqual({ chat: "bot-helper", stopped: false });
    await f.api.sendMessage("bot-helper", { text: "hi" });
    await f.adapter.session();
    f.adapter.lastSession?.text("done");
    f.adapter.lastSession?.end();
    await chatEvent(f, "bot-helper", "message", 2);
    expect(await f.api.stopChat("bot-helper")).toEqual({ chat: "bot-helper", stopped: false });
    await f.stop();
  });

  test("a task's chat refuses it: a task is ended by closing it", async () => {
    const f = await httpFixture();
    const task = (await f.api.openTask("alpha", { title: "t", text: "do t" })).id;
    const error = await refusal(f.api.stopChat(task));
    expect(error.status).toBe(409);
    expect(error.message).toBe("a task is ended by closing it");
    expect((await refusal(f.api.stopChat("bot-nobody"))).status).toBe(404);
    await f.stop();
  });
});

describe("messages with files", () => {
  test("an upload named in a message arrives as an attachment, and the chat tells its name, size and whether it is a picture", async () => {
    const f = await httpFixture();
    const picture = await f.api.uploadFile("bot-helper", bytesOf("PNGDATA"), { name: "cat.png" });
    const note = await f.api.uploadFile("bot-helper", bytesOf("hello"), { name: "notes.txt" });
    expect(picture).toMatchObject({ name: "cat.png", type: "image/png", size: 7, picture: true });
    expect(note).toMatchObject({ name: "notes.txt", type: "text/plain", size: 5, picture: false });
    const receipt = await f.api.sendMessage("bot-helper", { uploads: [picture.id, note.id] });
    expect(receipt.delivered).toBe(false);
    expect(receipt.message?.attachments).toEqual([
      { name: "cat.png", type: "image/png", size: 7, picture: true },
      { name: "notes.txt", type: "text/plain", size: 5, picture: false },
    ]);
    const chat = await f.api.readChat("bot-helper");
    expect(chat.messages[0]?.attachments.map((file) => [file.name, file.size, file.picture])).toEqual([
      ["cat.png", 7, true],
      ["notes.txt", 5, false],
    ]);
    // Taken: nothing waits any more.
    expect(uploadsOnDisk(f)).toEqual([]);
    await f.stop();
  });

  test("the agent is given the path of each file in its prompt", async () => {
    const f = await httpFixture();
    const up = await f.api.uploadFile("bot-helper", bytesOf("data"), { name: "report.pdf" });
    await f.api.sendMessage("bot-helper", { text: "read this", uploads: [up.id] });
    const session = await f.adapter.session();
    const path = join(f.attachmentsDir, "bot-helper");
    expect(session.request.prompt).toContain("read this");
    expect(session.request.prompt).toContain(path);
    expect(session.request.prompt).toContain("report.pdf");
    await f.stop();
  });

  test("a message with files does not go into the running reply: it waits for the next one", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "first" });
    const first = await f.adapter.session();
    const up = await f.api.uploadFile("bot-helper", bytesOf("x"), { name: "a.txt" });
    const receipt = await f.api.sendMessage("bot-helper", { text: "and this", uploads: [up.id] });
    expect(receipt.delivered).toBe(false);
    first.text("one");
    first.end();
    const second = await f.adapter.session();
    expect(second.request.prompt).toContain("a.txt");
    second.end();
    await f.stop();
  });

  test("a file's name never decides a path, and the type comes from the name, not from what the sender claims", async () => {
    const f = await httpFixture();
    const response = await rawUpload(f, "bot-helper", "../../../escape.html", bytesOf("<script>1</script>"), {
      "content-type": "image/png",
    });
    expect(response.status).toBe(201);
    const up = (await response.json()) as { id: string; name: string; type: string; picture: boolean };
    expect(up.name).toBe("escape.html");
    // A claim of "image/png" is not read: the name says what it is.
    expect(up.type).toBe("application/octet-stream");
    expect(up.picture).toBe(false);
    const receipt = await f.api.sendMessage("bot-helper", { uploads: [up.id] });
    const message = receipt.message?.id ?? "";
    expect(existsSync(join(f.root, "escape.html"))).toBe(false);
    const stored = readdirSync(join(f.attachmentsDir, "bot-helper", message));
    expect(stored).toEqual(["0-escape.html"]);
    await f.stop();
  });

  test("a client reads an attachment back through its chat, served as a download no browser runs", async () => {
    const f = await httpFixture();
    const up = await f.api.uploadFile("bot-helper", bytesOf("<h1>hi</h1>"), { name: "página.html" });
    const receipt = await f.api.sendMessage("bot-helper", { uploads: [up.id] });
    const message = receipt.message?.id ?? "";
    const response = await f.api.readMessageFile("bot-helper", message, "0");
    expect(await response.text()).toBe("<h1>hi</h1>");
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    const disposition = response.headers.get("content-disposition") ?? "";
    expect(disposition.startsWith("attachment;")).toBe(true);
    expect(disposition).toContain("filename*=UTF-8''p%C3%A1gina.html");
    await f.stop();
  });

  test("a file is read back only through the chat it belongs to, and only what lies in that chat's folder", async () => {
    const f = await httpFixture();
    const up = await f.api.uploadFile("bot-helper", bytesOf("secret"), { name: "a.txt" });
    const message = (await f.api.sendMessage("bot-helper", { uploads: [up.id] })).message?.id ?? "";
    expect((await refusal(f.api.readMessageFile("project-alpha", message, "0"))).status).toBe(404);
    expect((await refusal(f.api.readMessageFile("bot-helper", message, "1"))).status).toBe(404);
    expect((await refusal(f.api.readMessageFile("bot-helper", message, "-1"))).status).toBe(404);
    expect((await refusal(f.api.readMessageFile("bot-helper", "nothing", "0"))).status).toBe(404);
    // A record that points outside the chat's folder is not served, whatever it says.
    const outside = join(f.root, "outside.txt");
    writeFileSync(outside, "not yours");
    f.store.append([
      {
        kind: MESSAGE_FACT,
        payload: messageFactPayload({
          id: "m-forged",
          role: "person",
          text: "forged",
          attachments: [{ path: outside, name: "outside.txt", type: "text/plain", size: 9 }],
        }),
        cause: "chats:send",
        object: { type: CHAT_OBJECT_TYPE, id: "bot-helper" },
      },
    ]);
    expect((await refusal(f.api.readMessageFile("bot-helper", "m-forged", "0"))).status).toBe(404);
    await f.stop();
  });

  test("a message with files only needs no text, and a message with neither is refused", async () => {
    const f = await httpFixture();
    const error = await refusal(f.api.sendMessage("bot-helper", {}));
    expect(error.status).toBe(400);
    const up = await f.api.uploadFile("project-alpha", bytesOf("x"), { name: "a.txt" });
    expect((await f.api.sendMessage("project-alpha", { uploads: [up.id] })).message?.text).toBe("");
    await f.stop();
  });

  test("an upload named by another chat's message, twice, or after it is gone is refused and takes nothing", async () => {
    const f = await httpFixture();
    const up = await f.api.uploadFile("bot-helper", bytesOf("x"), { name: "a.txt" });
    expect((await refusal(f.api.sendMessage("project-alpha", { text: "hi", uploads: [up.id] }))).status).toBe(400);
    expect((await refusal(f.api.sendMessage("bot-helper", { text: "hi", uploads: [up.id, up.id] }))).status).toBe(400);
    // The refused messages took nothing: the file is still waiting.
    expect(uploadsOnDisk(f)).toHaveLength(1);
    await f.api.sendMessage("bot-helper", { text: "hi", uploads: [up.id] });
    expect((await refusal(f.api.sendMessage("bot-helper", { text: "again", uploads: [up.id] }))).status).toBe(400);
    await f.stop();
  });

  test("a task's chat takes no files", async () => {
    const f = await httpFixture();
    const task = (await f.api.openTask("alpha", { title: "t", text: "do t" })).id;
    expect((await refusal(f.api.uploadFile(task, bytesOf("x"), { name: "a.txt" }))).status).toBe(409);
    expect((await refusal(f.api.sendMessage(task, { text: "hi", uploads: ["u-1"] }))).status).toBe(409);
    expect((await refusal(f.api.removeUpload(task, "u-1"))).status).toBe(409);
    await f.stop();
  });
});

describe("the upload's limits", () => {
  test("a body past 25 MB is refused by its declared length before it is read", async () => {
    const f = await httpFixture();
    const big = zeros(MAX_UPLOAD_BYTES + 1);
    const response = await rawUpload(f, "bot-helper", "big.bin", big);
    expect(response.status).toBe(413);
    expect(((await response.json()) as { message: string }).message).toBe("a file may be at most 25 MB");
    expect(uploadsOnDisk(f)).toEqual([]);
    await f.stop();
  });

  test("a body that does not say its length is cut off as it is read, not held", async () => {
    const f = await httpFixture();
    let pulled = 0;
    const chunk = new Uint8Array(1024 * 1024);
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(chunk);
      },
    });
    const response = await rawUpload(f, "bot-helper", "endless.bin", endless);
    expect(response.status).toBe(413);
    // The server stopped reading soon after the limit: the stream is not drained.
    expect(pulled).toBeLessThan(MAX_UPLOAD_BYTES / chunk.byteLength + 20);
    expect(uploadsOnDisk(f)).toEqual([]);
    await f.stop();
  });

  test("a file sent without its length is kept at its real size, not at its claim", async () => {
    const f = await httpFixture();
    const piece = new Uint8Array(5);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(piece);
        controller.close();
      },
    });
    const response = await rawUpload(f, "bot-helper", "short.bin", body);
    expect(response.status).toBe(201);
    expect(((await response.json()) as { size: number }).size).toBe(5);
    await f.stop();
  });

  test("a file of exactly 25 MB is kept", async () => {
    const f = await httpFixture();
    const up = await f.api.uploadFile("bot-helper", zeros(MAX_UPLOAD_BYTES), { name: "full.bin" });
    expect(up.size).toBe(MAX_UPLOAD_BYTES);
    await f.stop();
  });

  test("an empty file is refused", async () => {
    const f = await httpFixture();
    expect((await refusal(f.api.uploadFile("bot-helper", zeros(0), { name: "empty.txt" }))).status).toBe(400);
    await f.stop();
  });

  test("a chat holds at most 10 files for its next message", async () => {
    const f = await httpFixture();
    for (let index = 0; index < 10; index += 1) {
      await f.api.uploadFile("bot-helper", bytesOf("x"), { name: `f${index}.txt` });
    }
    const error = await refusal(f.api.uploadFile("bot-helper", bytesOf("x"), { name: "one-more.txt" }));
    expect(error.status).toBe(413);
    expect(error.message).toBe("a message may carry at most 10 files");
    // Another chat has its own room.
    await f.api.uploadFile("project-alpha", bytesOf("x"), { name: "a.txt" });
    await f.stop();
  });

  test("uploads made at the same moment share the room: no more than 10 files are kept", async () => {
    const f = await httpFixture();
    const tries = await Promise.allSettled(
      Array.from({ length: 14 }, (_, index) => f.api.uploadFile("bot-helper", bytesOf("x"), { name: `p${index}.txt` })),
    );
    expect(tries.filter((item) => item.status === "fulfilled")).toHaveLength(10);
    expect(uploadsOnDisk(f)).toHaveLength(10);
    await f.stop();
  });

  test("parallel uploads to a nearly full chat are refused with 413, and none reads more of its body than its claim allows", async () => {
    const f = await httpFixture();
    // 99 MiB held: 1 MiB of room is left.
    for (let index = 0; index < 3; index += 1) {
      await f.api.uploadFile("bot-helper", zeros(MAX_UPLOAD_BYTES), { name: `p${index}.bin` });
    }
    await f.api.uploadFile("bot-helper", zeros(MAX_UPLOAD_BYTES - 1024 * 1024), { name: "q.bin" });
    const piece = 64 * 1024;
    const bodies = [endless(piece), endless(piece), endless(piece)];
    const answers = await Promise.all(bodies.map((body, index) => rawUpload(f, "bot-helper", `r${index}.bin`, body.stream)));
    expect(answers.map((answer) => answer.status)).toEqual([413, 413, 413]);
    const slack = 1024 * 1024;
    // One claimed the 1 MiB that was left and was cut off there; the others had no room and read next to nothing.
    const taken = bodies.map((body) => body.taken()).sort((left, right) => left - right);
    expect(taken[0]).toBeLessThan(slack);
    expect(taken[1]).toBeLessThan(slack);
    expect(taken[2]).toBeLessThan(2 * slack + 1024 * 1024);
    // A declared length over the room is refused at once, whatever follows.
    const declared = endless(piece);
    const over = await rawUpload(f, "bot-helper", "d.bin", declared.stream, { "content-length": String(2 * 1024 * 1024) });
    expect(over.status).toBe(413);
    expect(declared.taken()).toBeLessThan(slack);
    // What fits still goes in, beside the refused ones.
    const small = await rawUpload(f, "bot-helper", "ok.bin", zeros(100 * 1024));
    expect(small.status).toBe(201);
    await f.stop();
  });

  test("an upload that sends nothing for a time is refused with 408 on the injected clock, and gives its place back", async () => {
    const f = await httpFixture();
    for (let index = 0; index < 9; index += 1) await f.api.uploadFile("bot-helper", bytesOf("x"), { name: `f${index}.txt` });
    const stalled = endless(1024, true);
    const pending = rawUpload(f, "bot-helper", "slow.bin", stalled.stream);
    await f.beats.when(() => f.beats.timers.some((timer) => timer.live && timer.ms === UPLOAD_STALL_MS));
    // The tenth place is claimed: another upload finds none.
    expect((await rawUpload(f, "bot-helper", "late.bin", bytesOf("x"))).status).toBe(413);
    f.beats.fireTimeoutsOf(UPLOAD_STALL_MS);
    expect((await pending).status).toBe(408);
    expect((await rawUpload(f, "bot-helper", "again.bin", bytesOf("x"))).status).toBe(201);
    await f.stop();
  });

  test("an upload whose connection breaks gives its place back", async () => {
    const f = await httpFixture();
    for (let index = 0; index < 9; index += 1) await f.api.uploadFile("bot-helper", bytesOf("x"), { name: `f${index}.txt` });
    const abort = new AbortController();
    const stalled = endless(1024, true);
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: { authorization: `Bearer ${f.token}` },
      body: stalled.stream,
      duplex: "half",
      signal: abort.signal,
    };
    const broken = fetch(`${f.server.origin}/v1/chats/bot-helper/uploads?name=gone.bin`, init).catch(() => undefined);
    await f.beats.when(() => f.beats.timers.some((timer) => timer.live && timer.ms === UPLOAD_STALL_MS));
    expect((await rawUpload(f, "bot-helper", "late.bin", bytesOf("x"))).status).toBe(413);
    abort.abort();
    await broken;
    // The server notices the closed connection on its own time: each try is one more request, not a wait.
    let answer = 413;
    for (let tries = 0; tries < 2000 && answer === 413; tries += 1) {
      answer = (await rawUpload(f, "bot-helper", "after.bin", bytesOf("x"))).status;
    }
    expect(answer).toBe(201);
    await f.stop();
  });

  test("a missing or blank name is refused with 400 naming it, before any of the body is read", async () => {
    const f = await httpFixture();
    const missing = endless(64 * 1024);
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: { authorization: `Bearer ${f.token}` },
      body: missing.stream,
      duplex: "half",
    };
    const none = await fetch(`${f.server.origin}/v1/chats/bot-helper/uploads`, init);
    expect(none.status).toBe(400);
    expect(await none.json()).toEqual({ message: 'the request needs "name"', field: "name" });
    expect(missing.taken()).toBeLessThan(1024 * 1024);
    for (const name of ["", "   "]) {
      const blank = endless(64 * 1024);
      const response = await rawUpload(f, "bot-helper", name, blank.stream);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { field?: string }).field).toBe("name");
      expect(blank.taken()).toBeLessThan(1024 * 1024);
    }
    expect(uploadsOnDisk(f)).toEqual([]);
    await f.stop();
  });

  test("the files waiting in a chat add up to at most 100 MB, judged while the body is read", async () => {
    const f = await httpFixture();
    const part = zeros(MAX_UPLOAD_BYTES);
    for (let index = 0; index < 3; index += 1) await f.api.uploadFile("bot-helper", part, { name: `p${index}.bin` });
    // One byte short of the 100 MB is kept; two more bytes are not.
    const response = await rawUpload(f, "bot-helper", "last.bin", zeros(MAX_UPLOAD_BYTES - 1));
    expect(response.status).toBe(201);
    const over = await rawUpload(f, "bot-helper", "over.bin", bytesOf("xx"));
    expect(over.status).toBe(413);
    expect(((await over.json()) as { message: string }).message).toBe("the files of a message may add up to at most 100 MB");
    await f.stop();
  });
});

describe("an upload no message takes", () => {
  test("is taken back by the client before the message is sent", async () => {
    const f = await httpFixture();
    const up = await f.api.uploadFile("bot-helper", bytesOf("x"), { name: "a.txt" });
    expect(uploadsOnDisk(f)).toHaveLength(1);
    expect(await f.api.removeUpload("bot-helper", up.id)).toEqual(up);
    expect(uploadsOnDisk(f)).toEqual([]);
    expect((await refusal(f.api.removeUpload("bot-helper", up.id))).status).toBe(404);
    expect((await refusal(f.api.sendMessage("bot-helper", { text: "hi", uploads: [up.id] }))).status).toBe(400);
    // Another chat cannot take it back either.
    const other = await f.api.uploadFile("bot-helper", bytesOf("y"), { name: "b.txt" });
    expect((await refusal(f.api.removeUpload("project-alpha", other.id))).status).toBe(404);
    expect(uploadsOnDisk(f)).toHaveLength(1);
    await f.stop();
  });

  test("is deleted after a time on the injected clock, and a taken one stays", async () => {
    const f = await httpFixture();
    const kept = await f.api.uploadFile("bot-helper", bytesOf("kept"), { name: "kept.txt" });
    const message = (await f.api.sendMessage("bot-helper", { uploads: [kept.id] })).message?.id ?? "";
    await f.api.uploadFile("bot-helper", bytesOf("lost"), { name: "lost.txt" });
    expect(uploadsOnDisk(f)).toHaveLength(1);
    f.uploadClock.advance(UPLOAD_TTL_MS - 1);
    expect(uploadsOnDisk(f)).toHaveLength(1);
    f.uploadClock.advance(1);
    expect(uploadsOnDisk(f)).toEqual([]);
    expect(await (await f.api.readMessageFile("bot-helper", message, "0")).text()).toBe("kept");
    await f.stop();
  });

  test("is deleted when the server starts again", async () => {
    const f = await httpFixture();
    await f.api.uploadFile("bot-helper", bytesOf("left"), { name: "left.txt" });
    const before = uploadsOnDisk(f);
    expect(before).toHaveLength(1);
    const again = openChats({ store: f.store, adapters: [f.adapter], attachmentsDir: f.attachmentsDir });
    // The new module's first upload waits for the clean-up of what the run before left.
    const claim = await again.beginUpload("bot-helper");
    await claim.store("next.txt", new TextEncoder().encode("n"));
    const after = uploadsOnDisk(f);
    expect(after).toHaveLength(1);
    expect(after).not.toEqual(before);
    await f.stop();
  });
});

describe("tokens", () => {
  test("stopping, uploading, taking back and reading a file need a client token, as sending a message does", async () => {
    const f = await httpFixture();
    const up = await f.api.uploadFile("bot-helper", bytesOf("x"), { name: "a.txt" });
    const message = (await f.api.sendMessage("bot-helper", { uploads: [up.id] })).message?.id ?? "";
    const again = await f.api.uploadFile("bot-helper", bytesOf("y"), { name: "b.txt" });
    const revoked = createClientToken(f.store, { client: "old" }).token;
    revokeClientToken(f.store, "old");
    const sends = [
      ["POST", "/v1/chats/bot-helper/messages", '{"text":"hi"}'],
      ["POST", "/v1/chats/bot-helper/stop", undefined],
      ["DELETE", `/v1/chats/bot-helper/uploads/${again.id}`, undefined],
      ["GET", `/v1/chats/bot-helper/messages/${message}/files/0`, undefined],
    ] as const;
    for (const [method, path, body] of sends) {
      for (const token of [undefined, "operad_nonsense", f.session, revoked]) {
        expect((await raw(f, method, path, token, body)).status, `${method} ${path} with ${token ?? "no token"}`).toBe(401);
      }
    }
    for (const token of [undefined, "operad_nonsense", f.session, revoked]) {
      expect((await rawUpload(f, "bot-helper", "a.txt", bytesOf("x"), {}, token ?? "")).status).toBe(401);
    }
    // Nothing of those requests was done.
    expect(uploadsOnDisk(f)).toHaveLength(1);
    await f.stop();
  });
});
