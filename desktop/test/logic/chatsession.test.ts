// The session of an opened chat, both apps' (../../src/logic/chatsession.ts): what a refusal of each thing asked says,
// and what the two apps ask of it differently. Signals here are plain values.
import { describe, expect, test } from "bun:test";
import { OperadApiError, type Chat, type OperadClient, type TaskDetail } from "../../src/api/operad-api";
import { ChatSession, type Cells, type ChatSessionOptions } from "../../src/logic/chatsession";
import { fakeClient } from "../fake";

const cells: Cells = {
  signal: <T>(first: T) => {
    let value = first;
    return Object.assign((): T => value, {
      set: (next: T) => {
        value = next;
      },
      update: (change: (now: T) => T) => {
        value = change(value);
      },
    });
  },
  computed: <T>(read: (previous: T | undefined) => T) => () => read(undefined),
  untracked: <T>(read: () => T) => read(),
};

const CHAT: Chat = { id: "chat-b", owner: "research", kind: "bot", agent: "claude", messages: [], questions: [], answered: [], lastEventId: "1" };
/** An agent this computer does not have, as the server refuses it. */
const AGENT = new OperadApiError(409, 'this server does not run an agent named "gemini"', "agent");
const AGENT_SAID = "gemini is not installed on this computer.";
const PLAIN = new OperadApiError(409, "no");

function open(answers: Partial<OperadClient>, options: ChatSessionOptions = {}) {
  const fake = fakeClient({ readChat: () => Promise.resolve(CHAT), chatEvents: () => new Promise(() => undefined), ...answers });
  const told: string[] = [];
  const session = new ChatSession(cells, fake.client, "chat-b", { schedule: () => () => undefined, onRefusal: (line) => told.push(line), ...options });
  return { fake, session, told };
}

const field = (text: string) => ({ text: cells.signal(text), chips: cells.signal([]) });
const opened = async (made: ReturnType<typeof open>): Promise<ReturnType<typeof open>> => {
  await made.fake.next("readChat");
  await Promise.resolve();
  return made;
};

/** What each thing a person asks calls, and what the session does with its refusal. */
const ASKED: readonly { readonly name: string; readonly call: keyof OperadClient; readonly ask: (session: ChatSession) => Promise<unknown>; readonly gives: unknown; readonly agent: string }[] = [
  { name: "a reply", call: "sendMessage", ask: (s) => s.send(cells.signal("hello"), false), gives: { kind: "refused" }, agent: AGENT_SAID },
  { name: "a bot's message", call: "sendMessage", ask: (s) => s.sendBot(false), gives: { kind: "refused" }, agent: AGENT_SAID },
  { name: "a choice of the menu", call: "changeChatSettings", ask: (s) => s.choose("agent", "gemini"), gives: undefined, agent: AGENT_SAID },
  { name: "an edit of a waiting message", call: "changeWaiting", ask: (s) => s.editWaiting("w1", "x"), gives: false, agent: AGENT_SAID },
  { name: "a withdrawn message", call: "withdrawWaiting", ask: (s) => s.withdrawWaiting("w1"), gives: false, agent: AGENT_SAID },
  { name: "a waiting message sent now", call: "sendWaiting", ask: (s) => s.sendWaiting("w1"), gives: false, agent: AGENT_SAID },
  { name: "reflecting", call: "startReview", ask: (s) => s.reflect(), gives: undefined, agent: AGENT_SAID },
  // A stop says the server's line as it is.
  { name: "a stop", call: "stopChat", ask: (s) => s.stopReply(), gives: undefined, agent: AGENT.message },
];

describe("what a refusal says", () => {
  for (const one of ASKED) {
    test(one.name, async () => {
      for (const [error, line] of [[PLAIN, "no"], [AGENT, one.agent]] as const) {
        const { session, told } = await opened(open({ [one.call]: () => Promise.reject(error) }, { held: () => field("hello") }));
        expect(await one.ask(session)).toEqual(one.gives);
        expect(session.refusal()).toBe(line);
        expect(told).toEqual([line]);
      }
    });

    test(`${one.name}, after the page was left`, async () => {
      let refuse = (_: unknown): void => undefined;
      const { session, told } = await opened(open({ [one.call]: () => new Promise((_, reject) => (refuse = reject)) }, { held: () => field("hello") }));
      const asked = one.ask(session);
      session.dispose();
      refuse(PLAIN);
      await asked;
      expect(session.refusal()).toBeUndefined();
      expect(told).toEqual([]);
    });
  }
});

describe("what the two apps ask differently", () => {
  for (const [name, abortSend, aborted] of [["the desktop lets a reply that is being sent go on when the page is left", false, undefined], ["the phone ends its request", true, true]] as const) {
    test(name, async () => {
      const { fake, session } = await opened(open({ sendMessage: () => new Promise(() => undefined) }, { abortSend }));
      void session.send(cells.signal("hello"), false);
      session.dispose();
      expect((fake.of("sendMessage")[0]?.args[2] as AbortSignal | undefined)?.aborted).toBe(aborted);
    });
  }

  test("a question the stream says ended is told to the app, which drops what was typed for it", async () => {
    const body = `id: 2\ndata: ${JSON.stringify({ type: "question-end", question: "q1", reason: "answered" })}\n\n`;
    let tell = (_: string): void => undefined;
    const ended = new Promise<string>((resolve) => (tell = resolve));
    const made = open({ chatEvents: () => Promise.resolve(new Response(body)) }, { onQuestionEnd: (question) => tell(question) });
    expect(await ended).toBe("q1");
    made.session.dispose();
  });

  test("a question that ended reads the chat's choices again: an answer may have set its access", async () => {
    const at = (level: "edits" | "full"): Chat => ({ ...CHAT, settings: { agent: { value: "claude", isDefault: true }, model: { isDefault: true }, effort: { isDefault: true }, access: { value: level, isDefault: level === "edits" }, options: { models: [], typed: false, efforts: [], access: ["edits", "full"] } } });
    let held = at("edits");
    const body = `id: 2\ndata: ${JSON.stringify({ type: "question-end", question: "q1", reason: "answered" })}\n\n`;
    let tell = (_: string): void => undefined;
    const ended = new Promise<string>((resolve) => (tell = resolve));
    const { fake, session } = open(
      {
        readChat: () => Promise.resolve(held),
        chatEvents: () => {
          held = at("full");
          return Promise.resolve(new Response(body));
        },
      },
      { onQuestionEnd: (question) => tell(question) },
    );
    await ended;
    await fake.next("readChat");
    await fake.next("readChat");
    await Promise.resolve();
    await Promise.resolve();
    expect(session.view()?.settings?.access.value).toBe("full");
    session.dispose();
  });

  test("when a list of models may have arrived, the menu's choices are read again, also when it came while the chat was read", async () => {
    const offering = (...models: string[]): Chat => ({ ...CHAT, settings: { agent: { value: "claude", isDefault: true }, model: { isDefault: true }, effort: { isDefault: true }, access: { value: "edits", isDefault: true }, options: { models, typed: false, efforts: [], access: ["edits"] } } });
    let held = offering();
    const { fake, session } = open({ readChat: () => Promise.resolve(held) });
    const agents = { events: [{ type: "agents" as const }], reconnected: false };
    // Before the first read has answered.
    session.changed(agents);
    held = offering("opus");
    await fake.next("readChat");
    await Promise.resolve();
    await Promise.resolve();
    expect(fake.of("readChat")).toHaveLength(2);
    held = offering("opus", "sonnet");
    session.changed(agents);
    await Promise.resolve();
    await Promise.resolve();
    expect(session.view()?.settings?.options.models).toEqual(["opus", "sonnet"]);
    // For the choices alone it asks one message, not the whole chat.
    expect(fake.of("readChat")[2]?.args[1]).toEqual({ limit: "1" });
    // Another event reads nothing.
    session.changed({ events: [{ type: "projects" }], reconnected: false });
    expect(fake.of("readChat")).toHaveLength(3);
    session.dispose();
  });

  const detail = { id: "t1", createdAt: 0 } as TaskDetail;

  test("a task's folder made after its last event is read with the next message, while it works and none is named", async () => {
    const task = { id: "t1", state: "working" } as NonNullable<Chat["task"]>;
    let folder: string | undefined;
    const message = `data: ${JSON.stringify({ type: "message", message: { id: "m1", from: "person", text: "go", time: 1 } })}\n\n`;
    const last = `data: ${JSON.stringify({ type: "question-end", question: "q1" })}\n\n`;
    let push = (_: string): void => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (event) => controller.enqueue(new TextEncoder().encode(event));
      },
    });
    const ended = Promise.withResolvers<string>();
    const made = open({
      readChat: () => Promise.resolve({ ...CHAT, kind: "task", task }),
      chatEvents: () => Promise.resolve(new Response(body)),
      readTask: () => Promise.resolve({ ...detail, ...(folder === undefined ? {} : { folder }) }),
      listTasks: () => Promise.resolve({ tasks: [] }),
    }, { onQuestionEnd: (question) => ended.resolve(question) });
    await made.fake.next("readTask");
    await made.fake.next("chatEvents");
    folder = "/p/t1";
    push(message);
    await made.fake.next("readTask");
    await Promise.resolve();
    const now = made.session.detail();
    // The folder alone is a difference the page shows.
    expect(now.state === "loaded" ? now.value.folder : "not loaded").toBe("/p/t1");
    // With the folder named, a message reads nothing.
    push(message);
    push(last);
    // The stream is read in order: once the last event is heard, the message before it was.
    await ended.promise;
    expect(made.fake.of("readTask")).toHaveLength(2);
    made.session.dispose();
  });

  for (const [name, reports, shown] of [["a detail that differs in its result alone changes nothing where no reports are shown", false, undefined], ["and is shown where they are", true, "made"]] as const) {
    test(name, async () => {
      let result: string | undefined;
      const { session } = await opened(open({ readTask: () => Promise.resolve({ ...detail, ...(result === undefined ? {} : { result }) }), listTasks: () => Promise.resolve({ tasks: [] }) }, { reports }));
      session.loadDetail("t1");
      await Promise.resolve();
      result = "made";
      session.loadDetail("t1");
      await Promise.resolve();
      const now = session.detail();
      expect(now.state === "loaded" ? now.value.result : "not loaded").toBe(shown as string);
    });
  }
});
