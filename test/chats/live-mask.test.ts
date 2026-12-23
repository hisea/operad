/**
 * The secret values in live output: whatever the pieces a reply comes in, what
 * is sent is what masking the whole reply at once gives, and no part of a value.
 */

import { describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { afterAll } from "bun:test";
import type { AgentEvent } from "../../src/agents/index.ts";
import { FakeAdapter } from "../../src/agents/fake.ts";
import { maskStoredText, MessageItemBuilder } from "../../src/chats/items.ts";
import { LiveMask } from "../../src/chats/live-mask.ts";
import { SecretMask } from "../../src/chats/secret-mask.ts";
import { openChats, openStore, type ChatMessage, type ChatMessageItem } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const whole = (text: string, secrets: readonly string[]): string => maskStoredText(text, secrets, {});

// Values that begin another, stand in another, overlap another, repeat themselves, or are written differently in JSON.
const SECRETS = ["abcdef", "abcdefghij", "cdefgh", "ghijkl", "zzzzzz", 'pa"ss\\word', "line one\nline two"];

const TEXTS = [
  "say abcdef and abcdefghij now",
  "abcdefghijkl",
  "abcde is not one, abcdefgh is, abcdefabcdef too",
  "zzzzzzzzz then zzzzz",
  `it is pa"ss\\word or ${JSON.stringify('pa"ss\\word')} end`,
  `line one\nline two and ${JSON.stringify("line one\nline two")} and line one`,
  "ghijklabcdefghijzzzzzz",
  "ends with the start of one: abcd",
];

/** What the live mask sends for these pieces. */
function sent(pieces: readonly string[], secrets: readonly string[]): string {
  const mask = new LiveMask();
  return pieces.map((piece) => mask.push(piece, secrets).text).join("");
}

/** What may be sent of a text: what it masks to, less an end that could begin a value. */
function check(text: string, pieces: readonly string[], secrets: readonly string[] = SECRETS): void {
  const out = sent(pieces, secrets);
  const full = whole(text, secrets);
  expect(full.startsWith(out)).toBe(true);
  // An end that begins no value is closed by a character none has, and then everything is sent.
  const mask = new LiveMask();
  const closed = pieces.map((piece) => mask.push(piece, secrets).text).join("") + mask.push("|", secrets).text;
  expect(closed).toBe(whole(`${text}|`, secrets));
  for (const secret of secrets) expect(out).not.toContain(secret);
}

describe("a reply cut into pieces", () => {
  test("cut in two and in three at every place, it sends what masking the whole gives", () => {
    for (const text of TEXTS) {
      for (let first = 0; first <= text.length; first += 1) {
        check(text, [text.slice(0, first), text.slice(first)]);
        for (let second = first; second <= text.length; second += 1) {
          check(text, [text.slice(0, first), text.slice(first, second), text.slice(second)]);
        }
      }
    }
  });

  test("a character at a time, after each one nothing of a value that may still come is sent", () => {
    for (const text of TEXTS) {
      const mask = new LiveMask();
      let out = "";
      for (let at = 0; at < text.length; at += 1) {
        out += mask.push(text.charAt(at), SECRETS).text;
        // Whatever follows, what was sent stays the start of what the whole masks to.
        for (const rest of ["", ...SECRETS.flatMap((secret) => [secret, secret.slice(3)])]) {
          expect(whole(text.slice(0, at + 1) + rest, SECRETS).startsWith(out)).toBe(true);
        }
      }
    }
  });

  test("overlapping values go as one place, with no rest of either", () => {
    expect(whole("x abcdefghi y", ["abcdef", "defghi"])).toBe("x *** y");
    expect(sent(["x abcde", "fg", "hi y."], ["abcdef", "defghi"])).toBe("x *** y.");
  });

  test("a value added while the reply runs is not sent, also when it began in what was sent", () => {
    const mask = new LiveMask();
    expect(mask.push("the key is sk-li", [])).toEqual({ again: false, text: "the key is sk-li" });
    expect(mask.push("ve-0123456789 done", ["sk-live-0123456789"])).toEqual({ again: true, text: "the key is *** done" });
    // Held back when it came: nothing of it goes out.
    const early = new LiveMask();
    const set = ["sk-live-0123456789"];
    expect(early.push("a sk-li", set).text).toBe("a ");
    expect(early.push("ve-0123456789.", set).text).toBe("***.");
  });

  test("a value added however long after it was said is found, around a shorter one that was masked in it", () => {
    const long = `token-1${"9".repeat(20_000)}`;
    const mask = new LiveMask();
    mask.push(`it is ${long}`, ["token-1"]);
    for (let at = 0; at < 100; at += 1) mask.push("words ".repeat(100), ["token-1"]);
    const { again, text } = mask.push("", ["token-1", long]);
    expect(again).toBe(true);
    expect(text).toBe(`it is ***${"words ".repeat(10_000)}`);
  });

  test("only the new piece and a short end are looked at, however long the reply", () => {
    const looked = (pieces: number): number => {
      let longest = 0;
      const mask = new LiveMask();
      for (let at = 0; at < pieces; at += 1) {
        mask.push("words and abcd ".repeat(10), SECRETS);
        const held: unknown = Reflect.get(mask, "held");
        longest = Math.max(longest, typeof held === "string" ? held.length : Infinity);
      }
      return longest;
    };
    expect(looked(4_000)).toBe(looked(400 * 1));
  });
});

/** A chat whose agent is writing: what a watcher from the start shows, and what one that comes now is given. */
async function writing(): Promise<{
  readonly mask: SecretMask;
  readonly say: (piece: string) => Promise<void>;
  readonly shown: () => string;
  readonly late: () => string;
  /** Emits an event that makes no text and waits until the chat has taken it. */
  readonly emit: (event: AgentEvent) => Promise<void>;
  /** The steps as a watcher from the start shows them. */
  readonly steps: () => readonly ChatMessageItem[];
  /** The steps a watcher that comes now is given. */
  readonly lateSteps: () => readonly ChatMessageItem[];
  /** Ends the reply and gives it as stored. */
  readonly stored: () => Promise<ChatMessage>;
  readonly end: () => Promise<void>;
  /** Sends a message into the running reply that the session does not take until the returned function is called. */
  readonly holdDelivery: () => () => void;
  /** The stored reply of a session whose end was emitted already. */
  readonly ended: () => Promise<ChatMessage>;
  /** What the senders were told of a reply that failed. */
  readonly rejected: readonly string[];
}> {
  const store = openStore({ path: join(await tempRoot(), "store.sqlite") });
  const adapter = new FakeAdapter();
  const mask = new SecretMask();
  const chats = openChats({ store, adapters: [adapter], mask });
  const chat = chats.open({ agent: "fake", folder: "/tmp" });
  let shown = "";
  let arrived = (): void => undefined;
  chats.watchOutput(chat.id, (output) => {
    shown = shown.slice(0, output.from) + output.text;
    arrived();
  });
  const steps = new Map<number, ChatMessageItem>();
  chats.watchItems(chat.id, (live) => steps.set(live.index, live.item));
  const done = chats.sendMessage(chat.id, { text: "go" });
  while (adapter.lastSession === undefined) await new Promise((resolve) => setImmediate(resolve));
  const session = adapter.lastSession;
  let delivered: Promise<unknown> = Promise.resolve();
  const rejected: string[] = [];
  const ended = async (): Promise<ChatMessage> => {
    // A failed reply rejects its senders; what is stored is looked at here.
    for (const outcome of await Promise.allSettled([done, delivered])) if (outcome.status === "rejected") rejected.push(String(outcome.reason));
    const reply = (await chats.messages(chat.id)).find((message) => message.role === "agent");
    store.close();
    if (reply === undefined) throw new Error("no reply was stored");
    return reply;
  };
  return {
    ended,
    rejected,
    holdDelivery: () => {
      let release = (): void => undefined;
      spyOn(session, "sendMessage").mockReturnValue(new Promise((resolve) => (release = () => resolve(true))));
      delivered = chats.sendMessage(chat.id, { text: "more" });
      return () => release();
    },
    emit: async (event) => {
      session.emit(event);
      await new Promise((resolve) => setImmediate(resolve));
    },
    steps: () => [...steps.values()],
    lateSteps: () => {
      const given = new Map<number, ChatMessageItem>();
      chats.watchItems(chat.id, (live) => given.set(live.index, live.item))();
      return [...given.values()];
    },
    stored: async () => {
      session.end();
      return ended();
    },
    mask,
    say: async (piece) => {
      const told = new Promise<void>((resolve) => (arrived = resolve));
      session.text(piece);
      await told;
    },
    shown: () => shown,
    late: () => {
      let given = "";
      chats.watchOutput(chat.id, (output) => (given = output.text))();
      return given;
    },
    end: async () => {
      session.end();
      await done;
      store.close();
    },
  };
}

describe("the live output of a chat", () => {
  test("another chat's session that starts during a long reply makes nothing of it be looked at again", async () => {
    const store = openStore({ path: join(await tempRoot(), "store.sqlite") });
    const adapter = new FakeAdapter();
    const chats = openChats({ store, adapters: [adapter], secrets: ["token-12345678"] });
    const sessionOf = async (chat: string): Promise<{ session: NonNullable<FakeAdapter["lastSession"]>; done: Promise<unknown> }> => {
      const before = adapter.lastSession;
      const done = chats.sendMessage(chat, { text: "go" });
      let session = adapter.lastSession;
      while (session === undefined || session === before) {
        await new Promise((resolve) => setImmediate(resolve));
        session = adapter.lastSession;
      }
      return { session, done };
    };
    const [one, two] = [chats.open({ agent: "fake", folder: "/tmp" }), chats.open({ agent: "fake", folder: "/tmp" })];
    let arrived = (): void => undefined;
    let last = "";
    chats.watchOutput(one.id, (output) => {
      last = output.text;
      arrived();
    });
    const first = await sessionOf(one.id);
    const say = async (piece: string): Promise<void> => {
      const told = new Promise<void>((resolve) => (arrived = resolve));
      first.session.text(piece);
      await told;
    };
    await say("words ".repeat(10_000));
    const pushed = spyOn(LiveMask.prototype, "push");
    const second = await sessionOf(two.id);
    await say("more");
    expect(pushed.mock.results.map((result) => result.value)).toEqual([{ again: false, text: "more" }]);
    expect(last).toBe("more");
    pushed.mockRestore();
    for (const { session, done } of [first, second]) {
      session.end();
      await done;
    }
    store.close();
  });

  test("a value that becomes secret after it was sent is told again masked, and a new watcher never gets it", async () => {
    const reply = await writing();
    await reply.say("token-12345678 ");
    expect(reply.shown()).toBe("token-12345678 ");
    reply.mask.begin("another", ["token-12345678"]);
    await reply.say("and on");
    expect(reply.shown()).toBe("*** and on");
    expect(reply.late()).toBe("*** and on");
    await reply.end();
  });

  test("a longer value that begins with one already masked leaves no rest of itself", async () => {
    const reply = await writing();
    reply.mask.begin("one", ["token-1"]);
    await reply.say("it is token-12345678 ");
    expect(reply.shown()).toBe("it is ***2345678 ");
    reply.mask.begin("two", ["token-12345678"]);
    await reply.say("and on");
    expect(reply.shown()).toBe("it is *** and on");
    expect(reply.late()).toBe("it is *** and on");
    await reply.end();
  });

  test("a value added while the agent says nothing is not given to a new watcher, and the others are told again", async () => {
    const reply = await writing();
    await reply.say("token-12345678 ");
    reply.mask.begin("another", ["token-12345678"]);
    expect(reply.late()).toBe("*** ");
    expect(reply.shown()).toBe("*** ");
    await reply.end();
  });
});

describe("the steps of a running reply", () => {
  const SECRET = "token-12345678";
  const start = (summary: string): AgentEvent => ({ type: "tool-start", id: "t", name: "Read", summary });
  const failed: AgentEvent = { type: "tool-end", id: "t", error: `no ${SECRET} here` };
  const read = (summary: string, more: object = {}): object => ({ kind: "tool", name: "Read", summary, result: "running", ...more });

  test("a new watcher is not given a value that became secret after the step was shown", async () => {
    const reply = await writing();
    await reply.emit(start(`cat ${SECRET}`));
    await reply.emit(failed);
    await reply.emit({ type: "thinking", text: `it was ${SECRET}` });
    reply.mask.begin("another", [SECRET]);
    expect(reply.lateSteps()).toEqual([
      read("cat ***", { result: "failed", error: "no *** here" }),
      { kind: "thinking", text: "it was ***" },
    ] as ChatMessageItem[]);
    await reply.end();
  });

  test("a present watcher is sent the steps again, masked, with the next thing the agent does", async () => {
    for (const next of [{ type: "text", text: "on" }, { type: "thinking", text: "on" }] as const) {
      const reply = await writing();
      await reply.emit(start(`cat ${SECRET}`));
      await reply.emit(failed);
      reply.mask.begin("another", [SECRET]);
      await reply.emit(next);
      expect(reply.steps()[0]).toEqual(read("cat ***", { result: "failed", error: "no *** here" }) as ChatMessageItem);
      await reply.end();
    }
  });

  test("a new watcher of the steps has the present watchers of the text told again too", async () => {
    const reply = await writing();
    await reply.say(`${SECRET} `);
    reply.mask.begin("another", [SECRET]);
    reply.lateSteps();
    expect(reply.shown()).toBe("*** ");
    await reply.end();
  });

  test("a new watcher of the text has the present watchers of the steps told again too", async () => {
    const reply = await writing();
    await reply.emit(start(`cat ${SECRET}`));
    reply.mask.begin("another", [SECRET]);
    reply.late();
    expect(reply.steps()).toEqual([read("cat ***") as ChatMessageItem]);
    await reply.end();
  });

  test("a summary made here from the tool's input is made again, so a longer value leaves no rest", async () => {
    const reply = await writing();
    reply.mask.begin("one", ["token-1"]);
    await reply.emit({ type: "tool-start", id: "t", name: "Read", input: { path: SECRET } });
    expect(reply.steps()).toEqual([read("***2345678") as ChatMessageItem]);
    reply.mask.begin("two", [SECRET]);
    expect(reply.lateSteps()).toEqual([read("***") as ChatMessageItem]);
    const stored = await reply.stored();
    expect(stored.items).toEqual([read("***", { result: "ok" }) as ChatMessageItem]);
  });

  test("a step that ended before the value became secret is stored without it", async () => {
    const reply = await writing();
    await reply.emit(start(`cat ${SECRET}`));
    await reply.emit(failed);
    await reply.say(`read ${SECRET}`);
    reply.mask.begin("another", [SECRET]);
    const stored = await reply.stored();
    expect(stored.text).toBe("read ***");
    expect(stored.items?.[0]).toEqual(read("cat ***", { result: "failed", error: "no *** here" }) as ChatMessageItem);
    expect(JSON.stringify(stored)).not.toContain(SECRET);
  });

  test("the agent's error message is masked for the store and the senders with the values known then", async () => {
    const reply = await writing();
    reply.mask.begin("one", ["token-1"]);
    // A message on its way to the agent keeps the reply from being stored after the session ended.
    const deliver = reply.holdDelivery();
    await reply.emit({ type: "end", reason: "failed", sessionId: null, message: `bad ${SECRET}` });
    reply.mask.begin("two", [SECRET]);
    deliver();
    expect((await reply.ended()).failureMessage).toBe("bad ***");
    expect(reply.rejected.join()).toContain("bad ***");
    expect(reply.rejected.join()).not.toContain("2345678");
  });

  test("a thrown round error is masked for the store and the senders with the values known after the deliveries", async () => {
    const reply = await writing();
    reply.mask.begin("one", ["token-1"]);
    const deliver = reply.holdDelivery();
    // An event the chat cannot read breaks the round.
    await reply.emit({
      type: "thinking",
      get text(): string {
        throw new Error(`broke ${SECRET}`);
      },
    });
    reply.mask.begin("two", [SECRET]);
    deliver();
    expect((await reply.ended()).failureMessage).toBe("broke ***");
    expect(reply.rejected.join()).toContain("broke ***");
    expect(reply.rejected.join()).not.toContain("2345678");
  });

  test("a refusal reason that is the summary is made with the values of the moment, for a call that ended or not", async () => {
    const phrase = "it was denied by the access profile";
    const refused = (value: string): ChatMessageItem =>
      ({ kind: "tool", name: "Read", summary: `${phrase} ${value}`, result: "refused", reason: `${phrase} ${value}` }) as ChatMessageItem;
    const running = { kind: "tool", name: "Read", summary: `${phrase} ***`, result: "running" } as ChatMessageItem;
    for (const ended of [true, false]) {
      const reply = await writing();
      reply.mask.begin("one", ["token-1"]);
      await reply.emit({ type: "tool-start", id: "t", name: "Read", input: { path: `${phrase} ${SECRET}` } });
      if (ended) await reply.emit({ type: "tool-end", id: "t" });
      reply.mask.begin("two", [SECRET]);
      await reply.say("on");
      const live = ended ? refused("***") : running;
      expect(reply.steps()).toEqual([live]);
      expect(reply.lateSteps()).toEqual([live]);
      expect((await reply.stored()).items?.[0]).toEqual(refused("***"));
    }
  });

  test("with 500 steps and 20 secrets all steps are masked again only when the set changes", () => {
    const made = spyOn(MessageItemBuilder.prototype, "stored" as never);
    const secrets = Array.from({ length: 20 }, (_, at) => `secret-value-${at}`);
    let now: readonly string[] = secrets;
    const builder = new MessageItemBuilder({ profile: {}, cwd: "/work", secrets: () => now });
    for (let at = 0; at < 500; at += 1) {
      builder.toolStart({ id: `${at}`, name: "Read", summary: `read ${secrets[at % 20] ?? ""}` });
      builder.remask();
      builder.toolEnd({ id: `${at}` });
      builder.remask();
    }
    // One for each start and one for each end.
    expect(made).toHaveBeenCalledTimes(1000);
    now = [...secrets, "one-more-value"];
    builder.remask();
    builder.remask();
    expect(made).toHaveBeenCalledTimes(1500);
    made.mockRestore();
  });
});
