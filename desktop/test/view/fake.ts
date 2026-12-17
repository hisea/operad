// A fake of the generated API: each request is recorded, answered by the
// test's own function, and can be awaited by name.
import type {
  Bot,
  Chat,
  ChatEvent,
  Message,
  OperadClient,
  Project,
  Question,
  TaskSummary,
} from "../../src/api/operad-api";

export interface Call {
  readonly name: string;
  readonly args: readonly unknown[];
}

export interface FakeClient {
  readonly client: OperadClient;
  readonly calls: Call[];
  /** The next call of `name` (or one already made and not yet taken). */
  next(name: keyof OperadClient): Promise<Call>;
  /** The calls of `name` made so far. */
  of(name: keyof OperadClient): Call[];
}

export function fakeClient(answers: Partial<OperadClient>): FakeClient {
  const calls: Call[] = [];
  const taken = new Set<Call>();
  const waiting: { readonly name: string; readonly resolve: (call: Call) => void }[] = [];
  const handler: ProxyHandler<object> = {
    get: (_target, name) => {
      if (typeof name !== "string" || name === "then") return undefined;
      return (...args: unknown[]): unknown => {
        const call = { name, args };
        calls.push(call);
        const at = waiting.findIndex((entry) => entry.name === name);
        if (at >= 0) {
          taken.add(call);
          waiting.splice(at, 1)[0]?.resolve(call);
        }
        const answer: unknown = Reflect.get(answers, name);
        if (typeof answer !== "function") return Promise.reject(new Error(`unexpected request ${name}`));
        return Reflect.apply(answer, answers, args);
      };
    },
  };
  // A Proxy stands for every method of the interface.
  const client = new Proxy({}, handler) as OperadClient;
  return {
    client,
    calls,
    next: (name) => {
      const made = calls.find((call) => call.name === name && !taken.has(call));
      if (made !== undefined) {
        taken.add(made);
        return Promise.resolve(made);
      }
      return new Promise((resolve) => waiting.push({ name, resolve }));
    },
    of: (name) => calls.filter((call) => call.name === name),
  };
}

/** A task; an override of `undefined` leaves that field out (a working task has no reason). */
export function task(overrides: { readonly [K in keyof TaskSummary]?: TaskSummary[K] | undefined } = {}): TaskSummary {
  const made: Record<string, unknown> = {
    id: "261217-aaaa",
    title: "Fix the login page",
    owner: { type: "project", id: "web" },
    state: "pending",
    reason: "waits to be accepted",
    queue: "default",
    chat: "chat-task-aaaa",
    createdAt: 1,
    updatedAt: 2,
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete made[key];
    else made[key] = value;
  }
  // Every field of TaskSummary is set above or by the overrides.
  return made as unknown as TaskSummary;
}

export function project(overrides: Partial<Project> = {}): Project {
  return { id: "web", name: "Web site", chat: "chat-web", queues: ["default"], defaultQueue: "default", doneBy: "accept", ...overrides };
}

export function bot(overrides: Partial<Bot> = {}): Bot {
  return { id: "mail", name: "Mail bot", agent: "claude", model: "sonnet", chat: "chat-mail", ...overrides };
}

export function message(overrides: Partial<Message> = {}): Message {
  return { id: "m1", from: "agent", text: "Hello", attachments: [], time: 1, ...overrides };
}

export function question(overrides: Partial<Question> = {}): Question {
  return { id: "q1", text: "Which database?", askedAt: 1, ...overrides };
}

export function chat(overrides: Partial<Chat> = {}): Chat {
  return {
    id: "chat-task-aaaa",
    kind: "task",
    owner: "261217-aaaa",
    agent: "claude",
    messages: [message({ id: "m1", from: "person", text: "Fix the login page" })],
    questions: [],
    answered: [],
    lastEventId: "5",
    ...overrides,
  };
}

/** A chat stream the test writes into, as the server would. */
export interface FakeStream<T = ChatEvent> {
  readonly response: Response;
  push(event: T, id?: string): void;
  end(): void;
}

export function fakeStream<T = ChatEvent>(): FakeStream<T> {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(started) {
      controller = started;
    },
  });
  return {
    response: new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
    push(event, id) {
      controller?.enqueue(encoder.encode(`${id === undefined ? "" : `id: ${id}\n`}data: ${JSON.stringify(event)}\n\n`));
    },
    end() {
      controller?.close();
    },
  };
}
