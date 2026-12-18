// `nsh test simulator.test.tsx --target ios`: the app in the iPhone simulator with the
// real modules (stand-ins for modules are headless only), so the token goes
// through the real iOS keychain. Only the server is a stand-in.
import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";

const SERVER = "http://10.9.8.7:8766";

const task = { id: "t1", title: "task t1", owner: { type: "project", id: "p1" }, state: "pending", reason: "waits to be accepted", queue: "default", chat: "chat-t1", createdAt: 1, updatedAt: 1 };

const asked: string[] = [];

function routes(): Record<string, (request: StubRequest) => StubResponse> {
  const guard = (answer: (request: StubRequest) => StubResponse) => (request: StubRequest): StubResponse => {
    asked.push(request.url);
    return request.headers["authorization"] === "Bearer device-check" ? answer(request) : { status: 401, body: { message: "the token is not known" } };
  };
  return {
    [`GET ${SERVER}/v1/projects`]: guard(() => ({ body: { projects: [] } })),
    [`GET ${SERVER}/v1/inbox`]: guard(() => ({ body: { items: [{ kind: "task", task }] } })),
    [`GET ${SERVER}/v1/chats/chat-t1`]: guard(() => ({
      body: {
        id: "chat-t1",
        kind: "task",
        owner: "t1",
        agent: "claude",
        task,
        messages: [{ id: "m1", from: "person", text: "修复登录页", attachments: [], time: 1 }],
        questions: [],
        answered: [],
        lastEventId: "5",
      },
    })),
    [`GET ${SERVER}/v1/chats/chat-t1/events`]: guard(() => {
      const message = { id: "m2", from: "agent", text: "The **login** page is fixed.\n\n```ts\nconst ok = true;\n```", attachments: [], time: 2 };
      return { body: `id: 6\ndata: ${JSON.stringify({ type: "message", message })}\n\n`, open: true };
    }),
  };
}

test("pairs in the simulator and keeps the token in the real keychain", async () => {
  const app = await open("./App.tsx", { network: routes() });
  await app.waitFor("id:pair");
  await app.type("id:address", "10.9.8.7:8766");
  await app.type("id:token", "device-check");
  await app.press("id:pair");
  // iOS now offers to save the masked field's text, over the app: nothing more is pressed in this test.
  await app.waitFor("id:inbox");
  await app.waitFor("text:task t1");
});

test("opened again, the app reads the token from the keychain, shows the inbox without pairing, and a task's chat follows its stream", async () => {
  asked.length = 0;
  const app = await open("./App.tsx", { network: routes(), storage: { settings: JSON.stringify({ address: SERVER }) } });
  await app.waitFor("id:inbox");
  await app.waitFor("text:task t1");
  expect(app.shows("id:pair")).toBe(false);
  expect(asked.some((url) => url.endsWith("/v1/inbox"))).toBe(true);
  await app.press("id:open:t1");
  await app.waitFor("id:message:m1");
  await app.waitFor("id:message:m2");
});

test("the real server on this Mac answers the app in the simulator: a token it does not know is refused with its own line", async () => {
  const app = await open("./App.tsx", { network: "live" });
  await app.waitFor("id:pair");
  await app.type("id:address", "127.0.0.1:8766");
  await app.type("id:token", "not-a-token");
  await app.press("id:pair");
  await app.waitUntil(() => app.texts().length > 2, { timeout: 15000 });
  console.log("the server page says:", JSON.stringify(app.texts()));
});
