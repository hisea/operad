// Headless tests of the opened task page (`nsh test task.test.tsx`): the chat
// live from its stream, the question docked at the foot, a pending task and its
// buttons, the message field, the keyboard, the themes and Chinese. The server
// is a stand-in (./stand-in.ts) and the keychain a map.
import { expect, open, test, type App } from "nsh/test";
import { event, makeStandIn, routes, SERVER, task, TOKEN, type StandIn } from "./stand-in";

const SERVICE = "io.operad.ios.next";
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const MINUTE = 60_000;

interface Options {
  readonly theme?: string;
  readonly languages?: string[];
}

function openApp(w: StandIn, options: Options = {}): Promise<App> {
  const keychain = new Map<string, string>([[SERVER, TOKEN]]);
  return open("./App.tsx", {
    platform: "ios",
    clock: { time: NOW },
    storage: { settings: JSON.stringify({ address: SERVER }), ...(options.theme === undefined ? {} : { theme: options.theme }) },
    network: routes(w),
    ...(options.languages === undefined ? {} : { localeSettings: { languages: options.languages } }),
    modules: {
      "nsh-keychain": {
        "Keychain.get": (service: string, account: string) => (service === SERVICE ? (keychain.get(account) ?? null) : null),
        "Keychain.set": (service: string, account: string, value: string) => {
          if (service === SERVICE) keychain.set(account, value);
        },
        "Keychain.delete": (service: string, account: string) => {
          if (service === SERVICE) keychain.delete(account);
        },
      },
    },
  });
}

const detailOf = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...task(id, { title: `Task ${id}` }),
  after: [],
  checks: [],
  doneBy: "accept",
  openerMayAccept: false,
  instructions: [],
  reports: [],
  ...extra,
});

const person = (id: string, text: string, time = NOW - 10 * MINUTE) => ({ id, from: "person", text, attachments: [], time });
const agent = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, from: "agent", text, attachments: [], time: NOW - 5 * MINUTE, ...extra });

interface ChatOptions {
  readonly messages?: readonly unknown[];
  readonly questions?: readonly unknown[];
  readonly answered?: readonly unknown[];
  readonly state?: string;
  readonly summary?: Record<string, unknown>;
}

/** Puts a task, its detail and its chat in the stand-in, and the task in the Inbox. */
function withTask(w: StandIn, id: string, options: ChatOptions = {}): void {
  const summary = task(id, { title: `Task ${id}`, state: options.state ?? "working", step: "work", model: "anthropic/sonnet", updatedAt: NOW - MINUTE, ...options.summary });
  w.chats[`chat-${id}`] = {
    id: `chat-${id}`,
    kind: "task",
    owner: id,
    agent: "claude",
    task: summary,
    messages: options.messages ?? [person("m1", "Do the work")],
    questions: options.questions ?? [],
    answered: options.answered ?? [],
    lastEventId: "5",
  };
  w.details[id] ??= detailOf(id, summary);
  w.inbox = () => ({ body: { items: [{ kind: "task", task: summary }] } });
}

async function openTask(w: StandIn, id: string, options: Options = {}): Promise<App> {
  const app = await openApp(w, options);
  await app.waitFor(`id:row:task:${id}`);
  await app.press(`id:row:task:${id}`);
  await app.waitFor("id:task-page");
  return app;
}

const clockOf = (app: App) => {
  if (app.clock === null) throw new Error("the test needs a clock");
  return app.clock;
};

test("an opened task shows the person's message, the agent's Markdown with its code and link, and the reply's time and tokens", async () => {
  const w = makeStandIn();
  withTask(w, "t1", {
    messages: [
      person("m1", "手机的 token 作废以后，要能重新配对。"),
      agent("m2", "The server now refuses a **revoked** token. See [the notes](https://example.test/notes).\n\n```ts\nconst x = 1;\n```", { tookMs: 48_000, tokens: 12_000 }),
    ],
  });
  const app = await openTask(w, "t1");
  await app.waitFor("id:message:m2");
  expect(app.texts()).toContain("Task t1");
  expect(app.texts()).toContain("t1");
  expect(app.texts()).toContain("手机的 token 作废以后，要能重新配对。");
  expect(app.shows("id:message:m1")).toBe(true);
  expect(app.shows("id:code-block")).toBe(true);
  expect(app.texts()).toContain("claude");
  expect(app.texts()).toContain("48s · 12k tokens");
  expect(app.shows("id:copy:m2")).toBe(true);
});
