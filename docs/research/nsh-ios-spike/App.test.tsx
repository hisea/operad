// `nsh test`: the phone app headless, and with `--target ios` in the
// simulator, with stand-ins for the keychain and the server.
import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";

const SERVER = "http://10.0.0.5:8766";

const task = (id: string, state: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `task ${id}`,
  owner: { type: "project", id: "p1" },
  state,
  queue: "default",
  chat: `chat-${id}`,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

interface World {
  readonly items: Map<string, string>;
  inbox: unknown[];
  readonly lastEventIds: string[];
  readonly sent: string[];
}

function routes(w: World): Record<string, (request: StubRequest) => StubResponse> {
  const guard = (answer: (request: StubRequest) => StubResponse) => (request: StubRequest): StubResponse =>
    request.headers["authorization"] === "Bearer good" ? answer(request) : { status: 401, body: { message: "the token is not known" } };
  return {
    [`GET ${SERVER}/v1/projects`]: guard(() => ({ body: { projects: [] } })),
    [`GET ${SERVER}/v1/inbox`]: guard(() => ({ body: { items: w.inbox } })),
    [`GET ${SERVER}/v1/tasks*`]: guard(() => ({ body: { tasks: [task("t1", "pending"), task("t2", "working", { step: "check" })] } })),
    [`GET ${SERVER}/v1/chats/chat-t1`]: guard(() => ({
      body: {
        id: "chat-t1",
        kind: "task",
        owner: "t1",
        agent: "claude",
        task: task("t1", "pending", { reason: "waits to be accepted" }),
        messages: [{ id: "m1", from: "person", text: "Fix the login page", attachments: [], time: 1 }],
        questions: [],
        answered: [],
        lastEventId: "5",
      },
    })),
    [`GET ${SERVER}/v1/chats/chat-t1/events`]: guard((request) => {
      w.lastEventIds.push(request.headers["last-event-id"] ?? "");
      const message = { id: "m2", from: "agent", text: "The **login** page is fixed.", attachments: [], time: 2 };
      return { body: `id: 6\ndata: ${JSON.stringify({ type: "message", message })}\n\n`, open: true };
    }),
    [`POST ${SERVER}/v1/chats/chat-t1/messages`]: guard((request) => {
      w.sent.push(request.body ?? "");
      return { body: { chat: "chat-t1", message: { id: "m3", from: "person", text: "Thanks", attachments: [], time: 3 } } };
    }),
  };
}

async function openApp(w: World) {
  return open("./App.tsx", {
    platform: "ios",
    clock: {},
    network: routes(w),
    modules: {
      "nsh-keychain": {
        "Keychain.get": (_service: string, account: string) => w.items.get(account) ?? null,
        "Keychain.set": (_service: string, account: string, token: string) => void w.items.set(account, token),
        "Keychain.delete": (_service: string, account: string) => void w.items.delete(account),
      },
      "nsh-mermaid": { "Mermaid.render": () => "<svg/>" },
    },
  });
}

function world(): World {
  return { items: new Map(), inbox: [{ kind: "task", task: task("t1", "pending", { reason: "waits to be accepted" }) }], lastEventIds: [], sent: [] };
}

test("pairs by a typed address and token, keeping the token only after the server takes it", async () => {
  const w = world();
  const app = await openApp(w);
  await app.waitFor("id:pair");
  await app.type("id:address", "10.0.0.5:8766");
  await app.type("id:token", "bad");
  await app.press("id:pair");
  await app.waitFor("text:the token is not known");
  expect(w.items.size).toBe(0);
  await app.clear("id:token");
  await app.type("id:token", "good");
  await app.press("id:pair");
  await app.waitFor("id:inbox");
  expect(w.items.get(SERVER)).toBe("good");
});

test("the inbox shows a pending task with its actions, and its chat follows the stream", async () => {
  const w = world();
  w.items.set(SERVER, "good");
  const first = await openApp(w);
  // No saved choice yet: pairing shows, and pairing saves the choice.
  await first.type("id:address", "10.0.0.5:8766");
  await first.type("id:token", "good");
  await first.press("id:pair");
  await first.waitFor("id:inbox");
  await first.waitFor("text:task t1");
  await first.waitFor("text:Pending · waits to be accepted");
  await first.waitFor("id:done:t1");
  await first.press("id:open:t1");
  await first.waitFor("id:message:m1");
  await first.waitFor("id:message:m2");
  expect(w.lastEventIds).toEqual(["5"]);
  await first.type("id:draft", "Thanks");
  await first.press("id:send");
  await first.waitFor("id:message:m3");
  expect(JSON.parse(w.sent[0] ?? "{}")).toEqual({ text: "Thanks" });
});

// The tasks section is behind the system's tab bar, which `nsh test` has no
// step for (nsh 0.10: no selector matches a TabBar item, headless or in the
// simulator), so no test here chooses it.
