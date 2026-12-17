import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupTempRoots, waitUntil } from "../../support.ts";
import {
  ALBUM_QUIET_MS,
  downloadMedia,
  TelegramSource,
  type TelegramDocument,
  type TelegramPhotoSize,
  type TelegramUpdate,
} from "../../../src/connection/telegram/index.ts";
import { FILE_LIMIT_BYTES } from "../../../src/connection/telegram/files.ts";
import { FakeApi, createTelegramWorld, type TelegramTestWorld } from "./support.ts";

afterAll(cleanupTempRoots);

const instant = async (): Promise<void> => undefined;

function source(
  w: TelegramTestWorld,
  api: FakeApi,
  options: {
    readonly users?: readonly number[];
    readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly log?: (line: string) => void;
  } = {},
) {
  return new TelegramSource({
    api,
    store: w.store,
    chats: w.chats,
    home: w.home,
    allowed: options.users ?? [42],
    defaultBot: "default",
    clock: () => 1_700_000_000_000,
    ...(options.wait === undefined ? { wait: instant } : { wait: options.wait }),
    ...(options.log === undefined ? {} : { log: options.log }),
  });
}

function messageUpdate(
  updateId: number,
  fields: Record<string, unknown>,
  chatId = 555,
  userId = 42,
): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1_700_000_000,
      chat: { id: chatId, type: "private" },
      from: { id: userId },
      ...fields,
    },
  };
}

function photo(fileId: string, width: number, height: number, fileSize?: number): TelegramPhotoSize {
  return { file_id: fileId, width, height, ...(fileSize === undefined ? {} : { file_size: fileSize }) };
}

function document(fileId: string, fileName: string, fileSize?: number): TelegramDocument {
  return { file_id: fileId, file_name: fileName, ...(fileSize === undefined ? {} : { file_size: fileSize }) };
}

function store(api: FakeApi, fileId: string, path: string, text: string, size?: number): void {
  api.files.set(fileId, { path, bytes: new TextEncoder().encode(text), ...(size === undefined ? {} : { size }) });
}

async function onlyChat(w: TelegramTestWorld) {
  const chats = await w.chats.list();
  expect(chats).toHaveLength(1);
  const chat = chats[0];
  if (chat === undefined) throw new Error("no chat was opened");
  return chat;
}

describe("a file in a private message", () => {
  test("a photo's largest size is downloaded into the chat's attachment folder and its caption is the message", async () => {
    const w = await createTelegramWorld({ users: [42] });
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, {
        caption: "the largest one",
        photo: [photo("small", 90, 90, 10), photo("large", 800, 600, 1_000)],
      }),
    ];
    store(api, "small", "photos/small.jpg", "small");
    store(api, "large", "photos/large.jpg", "the larger photo");

    await source(w, api).poll();

    const chat = await onlyChat(w);
    const messages = chat.messages;
    expect(messages).toHaveLength(1);
    const message = messages[0];
    if (message === undefined) throw new Error("no message was recorded");
    expect(message.text).toBe("the largest one");
    expect(message.attachments).toHaveLength(1);
    const file = message.attachments[0];
    if (file === undefined) throw new Error("no attachment was recorded");
    expect(file.path.startsWith(`${w.home}/attachments`)).toBe(true);
    expect(file.name).toBe("large.jpg");
    expect(readFileSync(file.path, "utf8")).toBe("the larger photo");
    expect(api.getFileCalls.map((call) => call.fileId)).toEqual(["large"]);
    expect(api.downloadCalls.map((call) => call.filePath)).toEqual(["photos/large.jpg"]);
    expect(api.reactions).toHaveLength(1);
    await waitUntil(() => w.adapter.sessions.length === 1);
    w.close();
  });

  test("an album is one message with every item in message id order and the caption of the item that has one", async () => {
    const w = await createTelegramWorld({ users: [42] });
    const api = new FakeApi();
    api.updates = [
      messageUpdate(101, { media_group_id: "album-1", document: document("second", "second.pdf") }),
      messageUpdate(100, {
        caption: "both of them",
        media_group_id: "album-1",
        document: document("first", "first.pdf"),
      }),
    ];
    store(api, "first", "documents/first.pdf", "first");
    store(api, "second", "documents/second.pdf", "second");
    const waits: number[] = [];
    await source(w, api, {
      wait: async (ms) => {
        waits.push(ms);
      },
    }).poll();

    expect(waits).toEqual([ALBUM_QUIET_MS]);
    const chat = await onlyChat(w);
    expect(chat.messages).toHaveLength(1);
    const message = chat.messages[0];
    if (message === undefined) throw new Error("no message was recorded");
    expect(message.text).toBe("both of them");
    expect(message.attachments.map((file) => file.name)).toEqual(["first.pdf", "second.pdf"]);
    expect(message.attachments.map((file) => readFileSync(file.path, "utf8"))).toEqual(["first", "second"]);
    expect(api.reactions.map((reaction) => reaction.messageId)).toEqual([100, 101]);
    expect(readFileSync(`${w.home}/telegram/state.json`, "utf8")).toContain("102");
    w.close();
  });

  test("an album split across two reads becomes one message", async () => {
    const w = await createTelegramWorld({ users: [42] });
    const api = new FakeApi();
    const first = messageUpdate(100, {
      media_group_id: "split",
      document: document("first", "first.pdf"),
    });
    const second = messageUpdate(101, {
      caption: "the caption of the second",
      media_group_id: "split",
      document: document("second", "second.pdf"),
    });
    store(api, "first", "documents/first.pdf", "first");
    store(api, "second", "documents/second.pdf", "second");
    let reads = 0;
    api.getUpdates = async () => {
      reads += 1;
      return reads === 1 ? [first] : [first, second];
    };
    const waits: number[] = [];
    await source(w, api, {
      wait: async (ms) => {
        waits.push(ms);
      },
    }).poll();
    expect(waits).toEqual([ALBUM_QUIET_MS, ALBUM_QUIET_MS]);
    const chat = await onlyChat(w);
    expect(chat.messages).toHaveLength(1);
    expect(chat.messages[0]?.attachments.map((file) => file.name)).toEqual(["first.pdf", "second.pdf"]);
    w.close();
  });

  test("a file over the limit is not downloaded, and a line names it while the caption and other file still go through", async () => {
    const w = await createTelegramWorld({ users: [42] });
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, {
        caption: "one fits",
        media_group_id: "album-big",
        document: document("big", "huge.zip", FILE_LIMIT_BYTES + 1),
      }),
      messageUpdate(101, {
        media_group_id: "album-big",
        document: document("small", "small.txt"),
      }),
    ];
    store(api, "small", "documents/small.txt", "small enough");

    await source(w, api).poll();

    expect(api.getFileCalls.map((call) => call.fileId)).toEqual(["small"]);
    expect(api.downloadCalls.map((call) => call.filePath)).toEqual(["documents/small.txt"]);
    const line = api.sent.find((sent) => sent.text.includes("huge.zip"));
    expect(line?.text).toContain("20 MB");
    expect(line?.text).toContain("huge.zip");
    const chat = await onlyChat(w);
    const message = chat.messages[0];
    if (message === undefined) throw new Error("no message was recorded");
    expect(message.text).toBe("one fits");
    expect(message.attachments.map((file) => file.name)).toEqual(["small.txt"]);
    w.close();
  });

  test("a getFile or download that fails is logged with why and loses only that file", async () => {
    const w = await createTelegramWorld({ users: [42] });
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, { document: document("missing", "missing.pdf") }),
      messageUpdate(101, { document: document("broken", "broken.pdf") }),
    ];
    store(api, "broken", "documents/broken.pdf", "broken");
    api.beforeDownload = (request) => {
      if (request.filePath === "documents/broken.pdf") throw new Error("the connection ended");
    };
    const logged: string[] = [];
    await source(w, api, { log: (line) => logged.push(line) }).poll();
    expect(logged.join("\n")).toContain("could not name the file missing.pdf: Telegram has no such file");
    expect(logged.join("\n")).toContain("could not download the file broken.pdf: the connection ended");
    expect(api.sent.map((sent) => sent.text)).toEqual([
      "missing.pdf could not be downloaded.",
      "broken.pdf could not be downloaded.",
    ]);
    w.close();
  });

  test("a video, an audio file and a voice file are attachments too", async () => {
    const w = await createTelegramWorld({ users: [42] });
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, { media_group_id: "kinds", video: document("video", "clip.mp4") }),
      messageUpdate(101, { media_group_id: "kinds", audio: document("audio", "song.mp3") }),
      messageUpdate(102, { media_group_id: "kinds", voice: document("voice", "voice.oga") }),
    ];
    store(api, "video", "videos/clip.mp4", "video");
    store(api, "audio", "music/song.mp3", "audio");
    store(api, "voice", "voice/voice.oga", "voice");

    await source(w, api).poll();

    const chat = await onlyChat(w);
    const message = chat.messages[0];
    if (message === undefined) throw new Error("no message was recorded");
    expect(message.text).toBe("");
    expect(message.attachments.map((file) => file.name)).toEqual(["clip.mp4", "song.mp3", "voice.oga"]);
    expect(message.attachments.map((file) => readFileSync(file.path, "utf8"))).toEqual([
      "video",
      "audio",
      "voice",
    ]);
    w.close();
  });

  test("a resent update with a file is not downloaded or written again", async () => {
    const w = await createTelegramWorld({ users: [42] });
    const api = new FakeApi();
    api.updates = [messageUpdate(100, { document: document("one", "one.pdf") })];
    store(api, "one", "documents/one.pdf", "one");
    const telegram = source(w, api);
    await telegram.poll();
    await telegram.poll();

    const chat = await onlyChat(w);
    expect(chat.messages).toHaveLength(1);
    expect(api.getFileCalls).toHaveLength(1);
    expect(api.downloadCalls).toHaveLength(1);
    w.close();
  });

  test("a file over the limit with no caption opens no chat", async () => {
    const w = await createTelegramWorld({ users: [42] });
    const api = new FakeApi();
    api.updates = [messageUpdate(100, { document: document("big", "huge.zip", FILE_LIMIT_BYTES + 1) })];
    await source(w, api).poll();
    expect(api.getFileCalls).toHaveLength(0);
    expect(await w.chats.list()).toHaveLength(0);
    expect(api.sent.map((sent) => sent.text)).toEqual([
      "huge.zip is larger than the 20 MB limit; it was not downloaded.",
    ]);
    w.close();
  });

  test("a too-large file leaves no file in the chat's attachment folder", async () => {
    const w = await createTelegramWorld({ users: [42] });
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, {
        caption: "too big",
        document: document("big", "huge.bin", FILE_LIMIT_BYTES + 1),
      }),
    ];
    await source(w, api).poll();
    const chat = await onlyChat(w);
    expect(chat.messages).toHaveLength(1);
    expect(chat.messages[0]).toMatchObject({ text: "too big", attachments: [] });
    const folder = join(w.home, "attachments");
    expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([]);
    expect(api.sent.map((sent) => sent.text)).toContain(
      "huge.bin is larger than the 20 MB limit; it was not downloaded.",
    );
    w.close();
  });

  test("a file from someone not listed is not downloaded", async () => {
    const w = await createTelegramWorld({ users: [42] });
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, { document: document("stranger", "stranger.pdf") }, 555, 7),
      messageUpdate(101, { media_group_id: "strangers", document: document("stranger2", "two.pdf") }, 555, 7),
    ];
    store(api, "stranger", "documents/stranger.pdf", "stranger");
    store(api, "stranger2", "documents/two.pdf", "two");
    await source(w, api).poll();
    expect(api.getFileCalls).toHaveLength(0);
    expect(api.downloadCalls).toHaveLength(0);
    expect(await w.chats.list()).toHaveLength(0);
    w.close();
  });

  test("a name Telegram gives is a plain base name, and a file of the same name does not overwrite it", async () => {
    const w = await createTelegramWorld({ users: [42] });
    const api = new FakeApi();
    api.updates = [
      messageUpdate(100, { media_group_id: "same-name", document: document("a", "../../secrets/notes.txt") }),
      messageUpdate(101, { media_group_id: "same-name", document: document("b", "notes.txt") }),
    ];
    store(api, "a", "documents/a.txt", "first notes");
    store(api, "b", "documents/b.txt", "second notes");
    await source(w, api).poll();
    const chat = await onlyChat(w);
    const message = chat.messages[0];
    const first = message?.attachments[0];
    const second = message?.attachments[1];
    if (first === undefined || second === undefined) throw new Error("an attachment is missing");
    expect(first.name).toBe("notes.txt");
    expect(second.name).toBe("notes.txt");
    expect(first.path).not.toBe(second.path);
    expect(first.path.split("/")).not.toContain("..");
    expect(readFileSync(first.path, "utf8")).toBe("first notes");
    expect(readFileSync(second.path, "utf8")).toBe("second notes");
    w.close();
  });

  test("downloadMedia cleans a name before it reaches the attachment", async () => {
    const api = new FakeApi();
    store(api, "a", "documents/a.txt", "first");
    const outcome = await downloadMedia({
      api,
      media: { fileId: "a", name: "../../secrets/notes.txt", kind: "document" },
      messageId: 1,
      signal: new AbortController().signal,
    });
    expect(outcome.ok && outcome.name).toBe("notes.txt");
  });
});
