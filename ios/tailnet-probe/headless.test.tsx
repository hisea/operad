// Headless test (`nsh test headless.test.tsx`):
// verifies the probe app's full tailnet flow with stand-ins for nsh-tailnet,
// nsh-keychain, and the loopback proxy: login link -> running -> pairing over
// https://mac.example.ts.net -> reading /v1/inbox -> following a chat's SSE stream.
import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";

const PROXY = "http://127.0.0.1:49999";
const PROXY_SECRET = "probe-test-secret";
const TARGET = "https://mac.example.ts.net";
const LOGIN_URL = "https://login.tailscale.com/a/test123";

interface World {
  readonly keychain: Map<string, string>;
  backendState: string;
  authUrl: string | null;
  tailnet: string | null;
  readonly lastEventIds: string[];
  readonly proxyHeadersSeen: Array<{ readonly secret: string; readonly target: string }>;
}

function makeWorld(): World {
  return {
    keychain: new Map(),
    backendState: "Stopped",
    authUrl: null,
    tailnet: null,
    lastEventIds: [],
    proxyHeadersSeen: [],
  };
}

function routes(w: World): Record<string, (request: StubRequest) => StubResponse> {
  const guard = (answer: (request: StubRequest) => StubResponse) => (request: StubRequest): StubResponse => {
    const secret = request.headers["x-operad-tailnet-secret"] ?? "";
    const target = request.headers["x-operad-tailnet-target"] ?? "";
    w.proxyHeadersSeen.push({ secret, target });
    if (secret !== PROXY_SECRET) return { status: 403, body: "forbidden" };
    if (target !== TARGET) return { status: 400, body: "invalid target" };
    if (request.headers["authorization"] !== "Bearer good") {
      return { status: 401, body: { message: "the token is not known" } };
    }
    return answer(request);
  };

  const task = {
    id: "t1",
    title: "Check cellular tailnet",
    owner: { type: "project", id: "p1" },
    state: "pending",
    reason: "waits to be accepted",
    queue: "default",
    chat: "chat-t1",
    createdAt: 1,
    updatedAt: 1,
  };

  return {
    [`GET ${PROXY}/v1/projects`]: guard(() => ({ body: { projects: [] } })),
    [`GET ${PROXY}/v1/inbox`]: guard(() => ({ body: { items: [{ kind: "task", task }] } })),
    [`GET ${PROXY}/v1/chats/chat-t1`]: guard(() => ({
      body: {
        id: "chat-t1",
        kind: "task",
        owner: "t1",
        agent: "claude",
        task,
        messages: [{ id: "m1", from: "person", text: "Hello over tailnet", attachments: [], time: 1 }],
        questions: [],
        answered: [],
        lastEventId: "10",
      },
    })),
    [`GET ${PROXY}/v1/chats/chat-t1/events`]: guard((request) => {
      w.lastEventIds.push(request.headers["last-event-id"] ?? "");
      return {
        body: `id: 11\ndata: ${JSON.stringify({ type: "output", from: 0, text: "Streaming live reply" })}\n\n`,
        open: true,
      };
    }),
  };
}

test("starts node, shows login URL, pairs over tailnet, reads /v1/inbox and streams chat SSE", async () => {
  const w = makeWorld();
  const app = await open("./App.tsx", {
    platform: "ios",
    clock: {},
    network: routes(w),
    modules: {
      "nsh-keychain": {
        "Keychain.get": (_service: string, account: string) => w.keychain.get(account) ?? null,
        "Keychain.set": (_service: string, account: string, value: string) => void w.keychain.set(account, value),
        "Keychain.delete": (_service: string, account: string) => void w.keychain.delete(account),
      },
      "nsh-tailnet": {
        "Tailnet.isLinked": () => true,
        "Tailnet.start": () => {
          w.backendState = "NeedsLogin";
          w.authUrl = LOGIN_URL;
          w.tailnet = null;
          return { proxyUrl: PROXY, secret: PROXY_SECRET };
        },
        "Tailnet.status": () => ({
          backendState: w.backendState,
          authUrl: w.authUrl,
          tailnet: w.tailnet,
        }),
        "Tailnet.stop": () => {
          w.backendState = "Stopped";
          w.authUrl = null;
          w.tailnet = null;
        },
        "Tailnet.logOut": () => {
          w.backendState = "Stopped";
          w.authUrl = null;
          w.tailnet = null;
        },
        "Tailnet.dropSession": () => undefined,
      },
    },
  });

  // 1. Start the tailnet node: shows needs login and the login URL.
  await app.waitFor("text:stopped");
  await app.press("id:tailnet-toggle");
  await app.waitFor("text:needs login");
  await app.waitFor(`text:${LOGIN_URL}`);

  // Tapping Log in opens the login URL.
  await app.press("id:tailnet-login");
  expect(app.openedUrls()).toEqual([LOGIN_URL]);

  // 2. Complete login: status poll moves to running with tailnet name.
  w.backendState = "Running";
  w.authUrl = null;
  w.tailnet = "example.ts.net";
  if (app.clock === null) throw new Error("expected test clock");
  await app.clock.runFor(500);
  await app.waitFor("text:running · example.ts.net");

  // 3. Pair with a tailnet address and token, and read /v1/inbox over the loopback proxy.
  await app.type("id:address", TARGET);
  await app.type("id:token", "good");
  await app.press("id:pair");
  await app.waitFor("text:Check cellular tailnet");
  expect(w.keychain.get(TARGET)).toBe("good");
  expect(w.proxyHeadersSeen.length).toBeGreaterThanOrEqual(2);
  expect(w.proxyHeadersSeen[0]).toEqual({ secret: PROXY_SECRET, target: TARGET });

  // 4. Open the task's chat and receive a live SSE event through the proxy.
  await app.press("text:Check cellular tailnet");
  await app.waitFor("text:Streaming live reply");
  expect(w.lastEventIds).toEqual(["10"]);
});
