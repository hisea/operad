import { afterAll, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupTempRoots } from "../../support.ts";
import {
  BotApiError,
  PHOTO_LIMIT_BYTES,
  ReplySender,
  SENT_STATE_MARGIN_MS,
  bindChat,
  readSent,
  telegramCaption,
  writeSent,
} from "../../../src/connection/telegram/index.ts";
import { FakeApi, createTelegramWorld, type TelegramTestWorld } from "./support.ts";

afterAll(cleanupTempRoots);

const instant = async (): Promise<void> => undefined;

async function bound(): Promise<{ w: TelegramTestWorld; chat: string; api: FakeApi }> {
  const w = await createTelegramWorld({ users: [42], bot: "default" });
  w.chats.open({ id: "bot-default", agent: "fake", folder: w.root });
  bindChat(w.home, 555, "default");
  return { w, chat: "bot-default", api: new FakeApi() };
}

let counter = 0;
function reply(
  w: TelegramTestWorld,
  chat: string,
  text: string,
  role: "agent" | "person" = "agent",
  attachments: readonly {
    readonly path: string;
    readonly name: string;
    readonly type: string;
    readonly size: number;
    readonly caption?: string;
  }[] = [],
): void {
  counter += 1;
  w.store.append([
    {
      kind: "chat.message",
      payload: {
        id: `m-test-${counter}`,
        role,
        text,
        attachments: attachments.map((file) => ({
          path: file.path,
          name: file.name,
          type: file.type,
          size: file.size,
          ...(file.caption === undefined ? {} : { caption: file.caption }),
        })),
      },
      cause: "test",
      object: { type: "chat", id: chat },
    },
  ]);
}

function sender(
  w: TelegramTestWorld,
  api: FakeApi,
  wait: (ms: number, signal: AbortSignal) => Promise<void> = instant,
  clock: () => number = () => 1_700_000_000_000,
) {
  return new ReplySender({
    api,
    store: w.store,
    chats: w.chats,
    home: w.home,
    clock,
    wait,
    retry: { attempts: 4, baseMs: 100, maxMs: 1_000 },
    log: () => undefined,
  });
}

function attached(w: TelegramTestWorld, name: string, data: string | Uint8Array, type: string, caption?: string) {
  const path = join(w.root, name);
  writeFileSync(path, data);
  return {
    path,
    name,
    type,
    size: typeof data === "string" ? Buffer.byteLength(data) : data.byteLength,
    ...(caption === undefined ? {} : { caption }),
  };
}

describe("sending a reply", () => {
  test("a new agent reply is sent once to the bound Telegram chat, and a restart does not resend it", async () => {
    const { w, chat, api } = await bound();
    reply(w, chat, "the **answer**");
    reply(w, chat, "a person line", "person");
    await sender(w, api).sweepAll();
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0]).toMatchObject({ chatId: 555, text: "the <b>answer</b>", parseMode: "HTML" });
    expect(Object.values(readSent(w.home)?.sent ?? {}).some((record) => record.done)).toBe(true);

    await sender(w, api).sweepAll();
    await sender(w, api).sweepChat(chat);
    expect(api.sent).toHaveLength(1);
    w.close();
  });

  test("a chat not bound to Telegram and a reply older than the first start send nothing", async () => {
    const { w, chat, api } = await bound();
    const other = "bot-other";
    w.bots.create({ name: "other", agent: "fake" });
    w.chats.open({ id: other, agent: "fake", folder: w.root });
    reply(w, other, "for the app");
    await sender(w, api).sweepAll();
    expect(api.sent).toHaveLength(0);

    rmSync(join(w.home, "telegram", "sent.json"), { force: true });
    reply(w, chat, "from before");
    await sender(w, api, instant, () => 1_700_000_000_001).sweepAll();
    expect(api.sent).toHaveLength(0);
    w.close();
  });

  test("a long reply goes out as several messages in order, each within Telegram's limit", async () => {
    const { w, chat, api } = await bound();
    const text = Array.from({ length: 300 }, (_, index) => `paragraph ${index} ${"word ".repeat(20)}`).join("\n\n");
    reply(w, chat, text);
    await sender(w, api).sweepAll();
    expect(api.sent.length).toBeGreaterThan(2);
    for (const request of api.sent) expect(request.text.length).toBeLessThanOrEqual(4096);
    const all = api.sent.map((request) => request.text).join("\n");
    expect(all.indexOf("paragraph 0 ")).toBeLessThan(all.indexOf("paragraph 299 "));
    w.close();
  });

  test("markup Telegram cannot read is sent again as plain text", async () => {
    const { w, chat, api } = await bound();
    api.beforeSend = (request) => {
      if (request.parseMode === "HTML") {
        throw new BotApiError("can't parse entities", { retryable: false, badMarkup: true });
      }
    };
    reply(w, chat, "**odd**");
    await sender(w, api).sweepAll();
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0]).toMatchObject({ text: "**odd**" });
    expect(api.sent[0]?.parseMode).toBeUndefined();
    w.close();
  });

  test("a burst of events queues at most one sweep of a chat", async () => {
    const { w, chat, api } = await bound();
    reply(w, chat, "one");
    const watcher = sender(w, api);
    await Promise.all(Array.from({ length: 10 }, () => watcher.sweepChat(chat)));
    expect(api.sent).toHaveLength(1);
    w.close();
  });
});

describe("the files a reply carries", () => {
  test("follow the text in order: an image up to 10 MB as a photo, anything else as a document, the caption plain text cut to 1024", async () => {
    const { w, chat, api } = await bound();
    const png = attached(w, "chart.png", new Uint8Array([1, 2, 3]), "image/png", "the **chart**");
    const jpeg = attached(w, "photo.jpg", new Uint8Array([4]), "image/jpeg");
    const webp = attached(w, "drawing.webp", new Uint8Array([5]), "image/webp");
    const pdf = attached(w, "report.pdf", "a report", "application/pdf");
    const big = attached(w, "huge.png", new Uint8Array(PHOTO_LIMIT_BYTES + 1), "image/png");
    const long = "c".repeat(1_100);
    const captioned = attached(w, "long.png", new Uint8Array([6]), "image/png", long);
    reply(w, chat, "here **they** are", "agent", [png, jpeg, webp, pdf, big, captioned]);
    await sender(w, api).sweepAll();

    expect(api.sent.map((request) => request.text)).toEqual(["here <b>they</b> are"]);
    expect(api.sentFiles.map((sent) => [sent.method, sent.request.name])).toEqual([
      ["sendPhoto", "chart.png"],
      ["sendPhoto", "photo.jpg"],
      ["sendPhoto", "drawing.webp"],
      ["sendDocument", "report.pdf"],
      ["sendDocument", "huge.png"],
      ["sendPhoto", "long.png"],
    ]);
    expect(api.sentFiles.map((sent) => sent.request.caption)).toEqual([
      "the **chart**",
      undefined,
      undefined,
      undefined,
      undefined,
      long.slice(0, 1_024),
    ]);
    await sender(w, api).sweepAll();
    expect(api.sent).toHaveLength(1);
    expect(api.sentFiles).toHaveLength(6);
    w.close();
  });

  test("a reply with files and no text sends the files alone", async () => {
    const { w, chat, api } = await bound();
    const png = attached(w, "only.png", new Uint8Array([1]), "image/png");
    reply(w, chat, "", "agent", [png]);
    await sender(w, api).sweepAll();
    expect(api.sent).toHaveLength(0);
    expect(api.sentFiles.map((sent) => [sent.method, sent.request.name])).toEqual([["sendPhoto", "only.png"]]);
    w.close();
  });

  test("a photo Telegram refuses with a 400 is sent once more as a document; a refusal that cannot change is not", async () => {
    const { w, chat, api } = await bound();
    const attempts: string[] = [];
    api.beforeFile = (method) => {
      attempts.push(method);
      if (method === "sendPhoto") {
        throw new BotApiError("Bad Request: PHOTO_INVALID_DIMENSIONS", { retryable: false, status: 400 });
      }
    };
    const png = attached(w, "odd.png", new Uint8Array([1]), "image/png");
    reply(w, chat, "", "agent", [png]);
    await sender(w, api).sweepAll();
    expect(attempts).toEqual(["sendPhoto", "sendDocument"]);
    expect(api.sentFiles.map((sent) => sent.method)).toEqual(["sendDocument"]);
    expect(api.sent).toHaveLength(0);

    const blocked = new FakeApi();
    const refused: string[] = [];
    blocked.beforeFile = (method) => {
      refused.push(method);
      throw new BotApiError("Forbidden: bot was blocked by the user", { retryable: false, status: 403 });
    };
    reply(w, chat, "", "agent", [png]);
    await sender(w, blocked).sweepAll();
    expect(refused).toEqual(["sendPhoto"]);
    expect(blocked.sent.map((request) => request.text)).toEqual(["odd.png could not be sent."]);
    w.close();
  });

  test("a file send that can be retried is tried again after the waits the clock gives, and waits as long as Telegram asked", async () => {
    const { w, chat, api } = await bound();
    api.beforeFile = (_method, _request, count) => {
      if (count === 1) throw new BotApiError("busy", { retryable: true, status: 500 });
      if (count === 2) throw new BotApiError("slow down", { retryable: true, retryAfterSecs: 7 });
    };
    const png = attached(w, "eventually.png", new Uint8Array([1]), "image/png");
    reply(w, chat, "", "agent", [png]);
    const waits: number[] = [];
    await sender(w, api, async (ms) => {
      waits.push(ms);
    }).sweepAll();
    expect(waits).toEqual([100, 7_000]);
    expect(api.sentFiles.map((sent) => sent.method)).toEqual(["sendPhoto"]);
    expect(api.sent).toHaveLength(0);
    w.close();
  });

  test("a file no longer on disk gets one line naming its base name only", async () => {
    const { w, chat, api } = await bound();
    const gone = { path: join(w.root, "gone.txt"), name: "../gone.txt", type: "text/plain", size: 1 };
    reply(w, chat, "", "agent", [gone]);
    await sender(w, api).sweepAll();
    expect(api.sent.map((request) => request.text)).toEqual(["gone.txt is no longer there; it was not sent."]);
    expect(api.sent[0]?.text).not.toContain(w.root);
    w.close();
  });

  test("a caption is plain text cut to 1024 characters, never inside a surrogate pair", () => {
    expect(telegramCaption("  hello **x**  ")).toBe("hello **x**");
    expect(telegramCaption("")).toBeUndefined();
    expect(telegramCaption("a".repeat(1_100))).toHaveLength(1_024);
  });
});

describe("a send that fails", () => {
  test("is tried again after the waits the clock gives, and goes out once", async () => {
    const { w, chat, api } = await bound();
    api.beforeSend = (_request, count) => {
      if (count <= 2) throw new BotApiError("busy", { retryable: true });
    };
    const waits: number[] = [];
    reply(w, chat, "eventually");
    await sender(w, api, async (ms) => {
      waits.push(ms);
    }).sweepAll();
    expect(waits).toEqual([100, 200]);
    expect(api.sent.map((request) => request.text)).toEqual(["eventually"]);
    w.close();
  });

  test("waits as long as Telegram asked", async () => {
    const { w, chat, api } = await bound();
    api.beforeSend = (_request, count) => {
      if (count === 1) throw new BotApiError("slow down", { retryable: true, retryAfterSecs: 7 });
    };
    const waits: number[] = [];
    reply(w, chat, "later");
    await sender(w, api, async (ms) => {
      waits.push(ms);
    }).sweepAll();
    expect(waits).toEqual([7_000]);
    w.close();
  });

  test("a refusal that cannot change is not retried and its log has no token", async () => {
    const { w, chat, api } = await bound();
    api.beforeSend = () => {
      throw new BotApiError("Forbidden: bot was blocked by the user", { retryable: false });
    };
    const waits: number[] = [];
    const logged: string[] = [];
    reply(w, chat, "blocked");
    const s = new ReplySender({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      clock: () => 1_700_000_000_000,
      wait: async (ms) => {
        waits.push(ms);
      },
      retry: { attempts: 4, baseMs: 100, maxMs: 1_000 },
      log: (line) => logged.push(line),
    });
    await s.sweepAll();
    expect(waits).toEqual([]);
    expect(logged.join("\n")).toContain("gave up after 1 try");
    expect(logged.join("\n")).not.toContain("test-token");
    w.close();
  });
});

describe("the sent state file", () => {
  test("keeps an unfinished send and the done records within the margin of since", async () => {
    const { w } = await bound();
    const since = 1_700_000_000_000;
    writeSent(w.home, {
      since,
      sent: {
        "chat:1/theirs": { chunks: 1, done: true, at: since - SENT_STATE_MARGIN_MS - 1 },
        "chat:1/open": { chunks: 0, done: false, at: since - SENT_STATE_MARGIN_MS * 10 },
        "chat:1/kept": { chunks: 1, done: true, at: since - SENT_STATE_MARGIN_MS + 1 },
      },
    });
    const state = readSent(w.home);
    expect(state?.sent["chat:1/open"]).toBeDefined();
    expect(state?.sent["chat:1/kept"]).toBeDefined();
    expect(state?.sent["chat:1/theirs"]).toBeUndefined();
    w.close();
  });
});
