import { describe, expect, test } from "bun:test";
import {
  BotApiError,
  createBotApi,
  type BotApi,
  type TelegramUpdate,
} from "../../../src/connection/telegram/index.ts";
import { Secret } from "../../../src/store/index.ts";

describe("the Bot API", () => {
  test("sets one emoji reaction on the named message", async () => {
    const calls: string[] = [];
    const bodies: unknown[] = [];
    const api = createBotApi({
      token: new Secret("test-token"),
      fetch: async (url, init) => {
        calls.push(url);
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      },
    });
    await api.setMessageReaction({ chatId: 555, messageId: 100, reaction: "👀" });
    expect(calls[0]?.endsWith("/setMessageReaction")).toBe(true);
    expect(bodies[0]).toEqual({
      chat_id: 555,
      message_id: 100,
      reaction: [{ type: "emoji", emoji: "👀" }],
    });
  });

  test("sendPhoto and sendDocument post the file, its name and its caption as a multipart body", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const api = createBotApi({
      token: new Secret("test-token"),
      fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), { status: 200 });
      },
    });
    const id = await api.sendPhoto({
      chatId: 555,
      name: "a.png",
      bytes: new Uint8Array([1, 2]),
      type: "image/png",
      caption: "hi",
    });
    expect(id).toBe(7);
    expect(calls[0]?.url.endsWith("/sendPhoto")).toBe(true);
    const form = calls[0]?.init?.body;
    if (!(form instanceof FormData)) throw new Error("the body is not multipart");
    expect(form.get("chat_id")).toBe("555");
    expect(form.get("caption")).toBe("hi");
    const photo = form.get("photo");
    if (!(photo instanceof File)) throw new Error("no photo part");
    expect(photo.name).toBe("a.png");
    expect(new Uint8Array(await photo.arrayBuffer())).toEqual(new Uint8Array([1, 2]));

    await api.sendDocument({ chatId: 1, name: "b.txt", bytes: new Uint8Array([3]), type: "text/plain" });
    expect(calls[1]?.url.endsWith("/sendDocument")).toBe(true);
    const other = calls[1]?.init?.body;
    if (!(other instanceof FormData)) throw new Error("the body is not multipart");
    expect(other.get("caption")).toBeNull();
    const document = other.get("document");
    if (!(document instanceof File)) throw new Error("no document part");
    expect(document.name).toBe("b.txt");
  });

  test("a file transfer has its own time limit, and an upload that ended by it is not retried", async () => {
    const seen: number[] = [];
    const uploadLimit = new AbortController();
    const api = createBotApi({
      token: new Secret("test-token"),
      timeoutSignal: (ms) => {
        seen.push(ms);
        return ms === 30_000 ? new AbortController().signal : uploadLimit.signal;
      },
      fetch: async (url, init) => {
        if (url.endsWith("/sendDocument")) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            uploadLimit.abort();
          });
        }
        return new Response(JSON.stringify({ ok: true, result: { message_id: 9 } }), { status: 200 });
      },
    });
    const error = await api
      .sendDocument({ chatId: 1, name: "x.txt", bytes: new Uint8Array(), type: "text/plain" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BotApiError);
    if (!(error instanceof BotApiError)) throw error;
    expect(error.retryable).toBe(false);
    expect(error.message).toContain("upload took too long");

    await api.sendMessage({ chatId: 1, text: "hi" });
    await api.downloadFile({ filePath: "documents/a.txt" });
    expect(seen).toEqual([300_000, 30_000, 300_000]);
  });

  test("a refused file send never puts the token into its error, and carries the status", async () => {
    const token = "test-file-secret";
    const api = createBotApi({
      token: new Secret(token),
      fetch: async (url) => new Response(JSON.stringify({ ok: false, description: `no ${url}` }), { status: 400 }),
    });
    const error = await api
      .sendDocument({ chatId: 1, name: "x.txt", bytes: new Uint8Array(), type: "text/plain" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BotApiError);
    if (!(error instanceof BotApiError)) throw error;
    expect(error.message).not.toContain(token);
    expect(error.status).toBe(400);
    expect(error.retryable).toBe(false);
  });

  test("reads updates with topic ids and forum service fields", async () => {
    let seenUrl = "";
    const api = createBotApi({
      token: new Secret("test-token"),
      fetch: async (url) => {
        seenUrl = url;
        const updates: readonly TelegramUpdate[] = [
          {
            update_id: 1,
            message: {
              message_id: 10,
              date: 1_700_000_000,
              chat: { id: 555, type: "private" },
              from: { id: 42 },
              text: "hello",
              message_thread_id: 7,
              is_topic_message: true,
              forum_topic_created: { name: "Ideas" },
              forward_origin: { type: "user" },
            },
          },
          {
            update_id: 2,
            callback_query: {
              id: "cb",
              from: { id: 42 },
              message: { message_id: 10, chat: { id: 555, type: "private" }, message_thread_id: 7 },
              data: "o:0",
            },
          },
          {
            update_id: 3,
            message: {
              message_id: 11,
              date: 1_700_000_000,
              chat: { id: 555, type: "private" },
              from: { id: 42 },
              text: "older forward",
              forward_date: 1_600_000_000,
            },
          },
        ];
        return new Response(JSON.stringify({ ok: true, result: updates }), { status: 200 });
      },
    });
    const updates = await api.getUpdates({ offset: 0, timeoutSecs: 0 });
    expect(seenUrl).toContain("allowed_updates=");
    expect(updates).toHaveLength(3);
    expect(updates[0]?.message?.message_thread_id).toBe(7);
    expect(updates[0]?.message?.forum_topic_created).toEqual({ name: "Ideas" });
    expect(updates[0]?.message?.forward_origin).toEqual({ type: "user" });
    expect(updates[1]?.callback_query?.data).toBe("o:0");
    expect(updates[1]?.callback_query?.message?.message_thread_id).toBe(7);
    expect(updates[2]?.message?.forward_date).toBe(1_600_000_000);
  });

  test("sends the thread on every request that takes one", async () => {
    const urls: string[] = [];
    const api = createBotApi({
      token: new Secret("test-token"),
      fetch: async (url, init) => {
        urls.push(url);
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        if (url.endsWith("/sendMessage")) {
          expect(body.message_thread_id).toBe(7);
          return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      },
    });
    await api.sendMessage({ chatId: 555, text: "hi", messageThreadId: 7 });
    await api.sendChatAction({ chatId: 555, action: "typing", messageThreadId: 7 });
    await api.editMessage({ chatId: 555, messageId: 1, text: "x" });
    expect(urls.map((url) => url.split("/").at(-1))).toEqual(["sendMessage", "sendChatAction", "editMessageText"]);
  });

  test("the Bot API's own errors never carry the token, mean a server error can be retried and a bad request cannot", async () => {
    const token = "test-secret-abc";
    const api = createBotApi({
      token: new Secret(token),
      fetch: async (url) =>
        new Response(JSON.stringify({ ok: false, description: `bad ${url}`, parameters: { retry_after: 3 } }), {
          status: 429,
        }),
    });
    const error = await api.sendMessage({ chatId: 1, text: "x" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BotApiError);
    if (!(error instanceof BotApiError)) throw error;
    expect(error.message).not.toContain(token);
    expect(error.retryable).toBe(true);
    expect(error.retryAfterSecs).toBe(3);

    const bad = await createBotApi({
      token: new Secret("test-token"),
      fetch: async () => new Response(JSON.stringify({ ok: false, description: "bad request" }), { status: 400 }),
    })
      .sendMessage({ chatId: 1, text: "x" })
      .catch((caught: unknown) => caught);
    expect(bad).toBeInstanceOf(BotApiError);
    expect(bad instanceof BotApiError && bad.retryable).toBe(false);
  });

  test("the Bot API file URL hides the token and refuses a path that is not one file", async () => {
    const token = "test-file-token";
    const api = createBotApi({
      token: new Secret(token),
      fetch: async (url: string) => {
        throw new Error(`cannot reach ${url}`);
      },
    });
    const getFileError = await api.getFile({ fileId: "one" }).catch((caught: unknown) => caught);
    const downloadError = await api.downloadFile({ filePath: "documents/one.pdf" }).catch((caught: unknown) => caught);
    expect(String(getFileError)).not.toContain(token);
    expect(String(getFileError)).toContain("[redacted]");
    expect(String(downloadError)).not.toContain(token);
    expect(String(downloadError)).toContain("[redacted]");

    const other = createBotApi({
      token: new Secret("test-token"),
      fetch: async () => new Response("never", { status: 200 }),
    });
    const bad = await other.downloadFile({ filePath: "../outside" }).catch((caught: unknown) => caught);
    expect(String(bad)).toContain("not one file");
  });

  test("downloadFile refuses a file past its byte limit, cancelling a body with no reported size", async () => {
    let cancelled = false;
    let produced = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        produced += 1;
        if (produced <= 3) controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        else controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const api = createBotApi({
      token: new Secret("test-token"),
      fetch: async () => new Response(stream, { status: 200 }),
    });
    const error = await api
      .downloadFile({ filePath: "documents/big.bin", maxBytes: 5 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BotApiError);
    if (!(error instanceof BotApiError)) throw error;
    expect(error.tooLarge).toBe(true);
    expect(error.retryable).toBe(false);
    expect(error.message).toContain("byte limit");
    expect(cancelled).toBe(true);

    const declaredBody = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("the body should not be read when content-length is over the limit"));
      },
    });
    const declared = createBotApi({
      token: new Secret("test-token"),
      fetch: async () =>
        new Response(declaredBody, { status: 200, headers: { "content-length": "10" } }),
    });
    const refused = await declared
      .downloadFile({ filePath: "documents/big.bin", maxBytes: 5 })
      .catch((caught: unknown) => caught);
    expect(refused).toBeInstanceOf(BotApiError);
    expect(refused instanceof BotApiError && refused.tooLarge).toBe(true);

    const small = createBotApi({
      token: new Secret("test-token"),
      fetch: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    });
    expect(await small.downloadFile({ filePath: "documents/small.bin", maxBytes: 5 })).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });

  test("sendChatAction posts the typing action to the chat", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const api: BotApi = createBotApi({
      token: new Secret("test-token"),
      fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      },
    });
    await api.sendChatAction({ chatId: 555, action: "typing" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.endsWith("/sendChatAction")).toBe(true);
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ chat_id: 555, action: "typing" });
  });
  test("getMe says whether topics are on; createForumTopic and editForumTopic post the chat, thread and name", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const answers: unknown[] = [
      { ok: true, result: { username: "ada_bot", has_topics_enabled: true } },
      { ok: true, result: { username: "ada_bot" } },
      { ok: true, result: { message_thread_id: 77, name: "Notes", icon_color: 1 } },
      { ok: true, result: true },
      { ok: true, result: { name: "Notes" } },
    ];
    const api: BotApi = createBotApi({
      token: new Secret("test-token"),
      fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(answers.shift()), { status: 200 });
      },
    });
    expect(await api.getMe()).toEqual({ username: "ada_bot", hasTopicsEnabled: true });
    expect(await api.getMe()).toEqual({ username: "ada_bot" });
    expect(await api.createForumTopic({ chatId: 555, name: "Notes" })).toBe(77);
    await api.editForumTopic({ chatId: 555, threadId: 77, name: "Notes 2" });
    expect(calls.map((call) => call.url.split("/").at(-1))).toEqual(["getMe", "getMe", "createForumTopic", "editForumTopic"]);
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({ chat_id: 555, name: "Notes" });
    expect(JSON.parse(String(calls[3]?.init?.body))).toEqual({ chat_id: 555, message_thread_id: 77, name: "Notes 2" });
    // A topic made without a thread id is a refusal, not a topic.
    await expect(api.createForumTopic({ chatId: 555, name: "Notes" })).rejects.toThrow("without a thread id");
  });
});
