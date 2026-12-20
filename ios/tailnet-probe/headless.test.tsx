// Headless tests (`nsh test headless.test.tsx`):
// verify the probe app's full tailnet flow, pairing/unpairing, inbox states,
// chat SSE streaming, lifecycle observer, and network path observer using
// stand-ins for nsh-tailnet, nsh-keychain, and the loopback proxy.
import { expect, open, test, type App, type StubRequest, type StubResponse } from "nsh/test";

const PROXY = "http://127.0.0.1:49999";
const PROXY_SECRET = "probe-test-secret";
const TARGET = "https://mac.example.ts.net";
const LOGIN_URL = "https://login.tailscale.com/a/test123";

interface World {
  readonly keychain: Map<string, string>;
  backendState: string;
  authUrl: string | null;
  tailnet: string | null;
  statusError: string | null;
  startError: string | null;
  deleteError: string | null;
  startCalls: number;
  stopCalls: number;
  logOutCalls: number;
  dropSessionCalls: number;
  readonly lastEventIds: string[];
  readonly proxyHeadersSeen: Array<{ readonly secret: string; readonly target: string }>;
  inboxResponse: () => StubResponse;
  readChatResponse: (chatId: string) => StubResponse;
  eventsResponse: (chatId: string, request: StubRequest) => StubResponse;
}

const DEFAULT_TASK = {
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

function makeWorld(options: { readonly startRunning?: boolean } = {}): World {
  const startRunning = options.startRunning === true;
  const world: World = {
    keychain: new Map(),
    backendState: "Stopped",
    authUrl: null,
    tailnet: null,
    statusError: null,
    startError: null,
    deleteError: null,
    startCalls: 0,
    stopCalls: 0,
    logOutCalls: 0,
    dropSessionCalls: 0,
    lastEventIds: [],
    proxyHeadersSeen: [],
    inboxResponse: () => ({ body: { items: [{ kind: "task", task: DEFAULT_TASK }] } }),
    readChatResponse: (chatId) => ({
      body: {
        id: chatId,
        kind: "task",
        owner: "t1",
        agent: "claude",
        task: DEFAULT_TASK,
        messages: [{ id: "m1", from: "person", text: "Hello over tailnet", attachments: [], time: 1 }],
        questions: [],
        answered: [],
        lastEventId: "10",
      },
    }),
    eventsResponse: (_chatId, request) => {
      world.lastEventIds.push(request.headers["last-event-id"] ?? "");
      return {
        body: `id: 11\ndata: ${JSON.stringify({ type: "output", from: 0, text: "Streaming live reply" })}\n\n`,
        open: true,
      };
    },
  };
  if (startRunning) {
    world.tailnet = "example.ts.net";
  }
  return world;
}

function routes(w: World): Record<string, (request: StubRequest) => StubResponse> {
  const guard = (answer: (request: StubRequest) => StubResponse) => (request: StubRequest): StubResponse => {
    const secret = request.headers["x-nsh-tailnet-secret"] ?? "";
    const target = request.headers["x-nsh-tailnet-target"] ?? "";
    w.proxyHeadersSeen.push({ secret, target });
    if (secret !== PROXY_SECRET) return { status: 403, body: "forbidden" };
    if (target !== TARGET) return { status: 400, body: "invalid target" };
    if (request.headers["authorization"] !== "Bearer good") {
      return { status: 401, body: { message: "the token is not known" } };
    }
    return answer(request);
  };

  return {
    [`GET ${PROXY}/v1/projects`]: guard(() => ({ body: { projects: [] } })),
    [`GET ${PROXY}/v1/inbox`]: guard(() => w.inboxResponse()),
    [`GET ${PROXY}/v1/chats/*`]: guard((request) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/events")) {
        const chatId = url.pathname.slice("/v1/chats/".length, -"/events".length);
        return w.eventsResponse(chatId, request);
      }
      const chatId = url.pathname.slice("/v1/chats/".length);
      return w.readChatResponse(chatId);
    }),
  };
}

function openProbe(
  w: World,
  options: { readonly storage?: Record<string, string>; readonly startRunning?: boolean } = {},
): Promise<App> {
  const startRunning = options.startRunning === true;
  return open("./App.tsx", {
    platform: "ios",
    clock: {},
    storage: options.storage ?? null,
    network: routes(w),
    modules: {
      "nsh-keychain": {
        "Keychain.get": (_service: string, account: string) => w.keychain.get(account) ?? null,
        "Keychain.set": (_service: string, account: string, value: string) => void w.keychain.set(account, value),
        "Keychain.delete": (_service: string, account: string) => {
          if (w.deleteError !== null) throw new Error(w.deleteError);
          w.keychain.delete(account);
        },
      },
      "nsh-tailnet": {
        "Tailnet.isLinked": () => true,
        "Tailnet.start": () => {
          w.startCalls += 1;
          if (w.startError !== null) throw new Error(w.startError);
          if (startRunning) {
            w.backendState = "Running";
            w.authUrl = null;
            w.tailnet = "example.ts.net";
          } else {
            w.backendState = "NeedsLogin";
            w.authUrl = LOGIN_URL;
            w.tailnet = null;
          }
          return { proxyUrl: PROXY, secret: PROXY_SECRET };
        },
        "Tailnet.status": () => ({
          backendState: w.backendState,
          authUrl: w.authUrl,
          tailnet: w.tailnet,
          error: w.statusError,
        }),
        "Tailnet.stop": () => {
          w.stopCalls += 1;
          w.backendState = "Stopped";
          w.authUrl = null;
          w.tailnet = null;
        },
        "Tailnet.logOut": () => {
          w.logOutCalls += 1;
          w.backendState = "Stopped";
          w.authUrl = null;
          w.tailnet = null;
        },
        "Tailnet.dropSession": () => {
          w.dropSessionCalls += 1;
        },
      },
    },
  });
}

test("starts node, shows login URL, pairs over tailnet, reads /v1/inbox and streams chat SSE", async () => {
  const w = makeWorld();
  const app = await openProbe(w);

  // 1. Start the tailnet node: shows needs login and the login URL without opening a browser automatically.
  await app.waitFor("text:stopped");
  await app.press("id:tailnet-toggle");
  await app.waitFor("text:needs login");
  await app.waitFor(`text:${LOGIN_URL}`);
  expect(app.openedUrls()).toEqual([]);
  expect(app.storage()["tailnet.enabled"]).toBe("1");

  // Tapping Log in opens the login URL on demand.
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
  expect(app.texts()).toContain("Pending · waits to be accepted");
  expect(w.keychain.get(TARGET)).toBe("good");
  expect(app.storage()["settings"]).toContain(TARGET);
  expect(w.proxyHeadersSeen.length).toBeGreaterThanOrEqual(2);
  expect(w.proxyHeadersSeen[0]).toEqual({ secret: PROXY_SECRET, target: TARGET });

  // 4. Open the task's chat, receive a live SSE event through the proxy, and close it.
  await app.press("text:Check cellular tailnet");
  await app.waitFor("text:Streaming live reply");
  expect(w.lastEventIds).toEqual(["10"]);
  await app.press("id:chat-close");
  await app.waitUntil(() => !app.shows("id:chat-stream"));
});

test("turns the tailnet switch off, logs out, ignores saved disabled, and shows node start errors", async () => {
  const w = makeWorld({ startRunning: true });
  const app = await openProbe(w, { startRunning: true, storage: { "tailnet.enabled": "0" } });

  await app.waitFor("text:stopped");
  expect(w.startCalls).toBe(0);
  await app.press("id:tailnet-toggle");
  await app.waitFor("text:running · example.ts.net");
  expect(app.storage()["tailnet.enabled"]).toBe("1");

  // Turning the switch off stops the node and persists the disabled choice.
  const stopsBeforeOff = w.stopCalls;
  await app.press("id:tailnet-toggle");
  await app.waitFor("text:stopped");
  expect(w.stopCalls).toBe(stopsBeforeOff + 1);
  expect(app.storage()["tailnet.enabled"]).toBe("0");

  // Turn back on, then log out: calls logOut, stops the node, and clears enabled.
  await app.press("id:tailnet-toggle");
  await app.waitFor("text:running · example.ts.net");
  await app.press("id:tailnet-logout");
  await app.waitFor("text:stopped");
  expect(w.logOutCalls).toBe(1);
  expect(app.storage()["tailnet.enabled"]).toBe("0");

  // A start failure reports the D2 message on id:tailnet-message.
  w.startError = "the tailnet node is not running";
  await app.press("id:tailnet-toggle");
  await app.waitFor("id:tailnet-message");
  expect(app.texts()).toContain("the tailnet node is not running");
});

test("loads saved enabled and pairing on start, shows pair errors, and cleans up on unpair", async () => {
  const w = makeWorld({ startRunning: true });
  w.keychain.set(TARGET, "good");
  const app = await openProbe(w, {
    startRunning: true,
    storage: {
      "tailnet.enabled": "1",
      settings: JSON.stringify({ address: TARGET }),
    },
  });

  // Saved enabled starts the node automatically and saved pairing loads /v1/inbox.
  await app.waitFor("text:running · example.ts.net");
  await app.waitFor(`text:Connected · ${TARGET}`);
  await app.waitFor("text:Check cellular tailnet");
  expect(w.startCalls).toBe(1);

  // Open a chat stream, then unpair: closes stream, stops node (keeping enabled), removes keychain + settings.
  await app.press("text:Check cellular tailnet");
  await app.waitFor("id:chat-stream");
  const stopsBeforeUnpair = w.stopCalls;
  await app.press("id:unpair");
  await app.waitFor("id:pair");
  expect(app.shows("id:chat-stream")).toBe(false);
  expect(app.shows("id:inbox-reload")).toBe(false);
  expect(w.stopCalls).toBe(stopsBeforeUnpair + 1);
  expect(w.keychain.has(TARGET)).toBe(false);
  expect(app.storage()["settings"]).toBeUndefined();
  expect(app.storage()["tailnet.enabled"]).toBe("1");

  // Re-pairing with a bad token displays the server's error on id:pair-error and keeps the typed token.
  await app.press("id:tailnet-toggle");
  await app.press("id:tailnet-toggle");
  await app.waitFor("text:running · example.ts.net");
  await app.type("id:address", TARGET);
  await app.type("id:token", "wrong");
  await app.press("id:pair");
  await app.waitFor("id:pair-error");
  expect(app.texts()).toContain("the token is not known");
  expect(app.value("id:token")).toBe("wrong");

  // Re-pairing with the valid token succeeds and clears the token field (visible once unpaired again).
  await app.clear("id:token");
  await app.type("id:token", "good");
  await app.press("id:pair");
  await app.waitFor(`text:Connected · ${TARGET}`);
  await app.press("id:unpair");
  await app.waitFor("id:pair");
  expect(app.value("id:token")).toBe("");
});

test("unpair still clears saved settings when keychain deletion fails", async () => {
  const w = makeWorld({ startRunning: true });
  w.keychain.set(TARGET, "good");
  w.deleteError = "the keychain item could not be removed";
  const app = await openProbe(w, {
    startRunning: true,
    storage: {
      "tailnet.enabled": "1",
      settings: JSON.stringify({ address: TARGET }),
    },
  });

  await app.waitFor(`text:Connected · ${TARGET}`);
  await app.press("id:unpair");
  await app.waitFor("id:pair");
  expect(app.storage()["settings"]).toBeUndefined();
});

test("inbox shows error, reloads to empty, renders task/question/login items, and handles SSE reconnect and readChat failure", async () => {
  const w = makeWorld({ startRunning: true });
  w.keychain.set(TARGET, "good");
  w.inboxResponse = () => ({ status: 500, body: { message: "server error" } });
  const app = await openProbe(w, {
    startRunning: true,
    storage: {
      "tailnet.enabled": "1",
      settings: JSON.stringify({ address: TARGET }),
    },
  });

  // Initial inbox failure shows id:inbox-error.
  await app.waitFor("id:inbox-error");
  expect(app.texts()).toContain("server error");

  // Reload recovers to empty state.
  w.inboxResponse = () => ({ body: { items: [] } });
  await app.press("id:inbox-reload");
  await app.waitFor("id:inbox-empty");
  expect(app.texts()).toContain("Nothing here");

  // Reload renders task (without title/reason), question (with and without task), and login items.
  w.inboxResponse = () => ({
    body: {
      items: [
        {
          kind: "task",
          task: {
            id: "task-bare",
            owner: { type: "project", id: "p1" },
            state: "working",
            queue: "default",
            chat: "chat-bare",
            createdAt: 1,
            updatedAt: 1,
          },
        },
        {
          kind: "question",
          chat: "chat-q1",
          task: { id: "t-q1", title: "Confirm deploy" },
          question: {
            id: "q1",
            text: "Deploy to production?\n\nFolder: /work/app",
            details: [{ label: "Folder", value: "/work/app" }],
          },
        },
        {
          kind: "question",
          chat: "chat-q2",
          question: { id: "q2", text: "Pick a branch" },
        },
        {
          kind: "login",
          prompt: "Sign in on Mac",
        },
      ],
    },
  });
  await app.press("id:inbox-reload");
  await app.waitFor("text:task-bare");
  const texts = app.texts();
  expect(texts).toContain("Working");
  expect(texts).toContain("Confirm deploy");
  expect(texts).toContain("Deploy to production?");
  expect(texts).not.toContain("Folder: /work/app");
  expect(texts).toContain("Chat");
  expect(texts).toContain("Pick a branch");
  expect(texts).toContain("Log in");
  expect(texts).toContain("Sign in on Mac");

  // Failed readChat leaves the inbox visible and clears activeChatId so background still stops the node.
  w.readChatResponse = (chatId) => {
    if (chatId === "chat-q2") return { status: 500, body: { message: "boom" } };
    return {
      body: {
        id: chatId,
        kind: "task",
        owner: "t-q1",
        agent: "claude",
        messages: [{ id: "m1", from: "person", text: "Deploy question", attachments: [], time: 1 }],
        questions: [],
        answered: [],
        lastEventId: "20",
      },
    };
  };
  await app.press("text:Pick a branch");
  expect(app.shows("id:chat-stream")).toBe(false);
  expect(app.shows("text:Confirm deploy")).toBe(true);
  const stopsBeforeBg = w.stopCalls;
  await app.setLifecycle("background");
  await app.waitFor("text:stopped");
  expect(w.stopCalls).toBe(stopsBeforeBg + 1);
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  await app.waitFor("text:running · example.ts.net");

  // Tapping the working question opens the chat stream and shows Reconnecting when the SSE stream ends.
  w.eventsResponse = (_chatId, request) => {
    w.lastEventIds.push(request.headers["last-event-id"] ?? "");
    return {
      body: `id: 21\ndata: ${JSON.stringify({ type: "output", from: 0, text: "Working on deploy" })}\n\n`,
      open: false,
    };
  };
  await app.press("text:Confirm deploy");
  await app.waitFor("text:Working on deploy");
  await app.waitFor("text:Reconnecting…");
  expect(w.lastEventIds).toEqual(["20"]);
});

test("lifecycle observer: background -> inactive -> active restarts node, active -> inactive -> active does not, and open stream keeps node up", async () => {
  const w = makeWorld({ startRunning: true });
  w.keychain.set(TARGET, "good");
  const app = await openProbe(w, {
    startRunning: true,
    storage: {
      "tailnet.enabled": "1",
      settings: JSON.stringify({ address: TARGET }),
    },
  });

  await app.waitFor("text:running · example.ts.net");
  await app.waitFor("text:Check cellular tailnet");
  expect(w.startCalls).toBe(1);
  const stopsAfterStart = w.stopCalls;

  // Notification shade (active -> inactive -> active, background never reached): no stop, no restart.
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  expect(w.stopCalls).toBe(stopsAfterStart);
  expect(w.startCalls).toBe(1);
  expect(w.dropSessionCalls).toBe(0);

  // Full iOS background return sequence (active -> inactive -> background -> inactive -> active):
  // stops on background, stays stopped on inactive, starts again on active.
  await app.setLifecycle("inactive");
  await app.setLifecycle("background");
  await app.waitFor("text:stopped");
  expect(w.stopCalls).toBe(stopsAfterStart + 1);
  expect(w.startCalls).toBe(1);

  await app.setLifecycle("inactive");
  expect(w.startCalls).toBe(1);
  expect(app.texts()).toContain("stopped");

  await app.setLifecycle("active");
  await app.waitFor("text:running · example.ts.net");
  expect(w.startCalls).toBe(2);

  // With an open chat stream, background keeps the node running and return drops the stale session.
  const stopsBeforeStreamBg = w.stopCalls;
  await app.press("text:Check cellular tailnet");
  await app.waitFor("text:Streaming live reply");
  await app.setLifecycle("background");
  expect(w.stopCalls).toBe(stopsBeforeStreamBg);
  await app.setLifecycle("inactive");
  expect(w.dropSessionCalls).toBe(0);
  await app.setLifecycle("active");
  expect(w.dropSessionCalls).toBe(1);
  expect(w.stopCalls).toBe(stopsBeforeStreamBg);
  expect(w.startCalls).toBe(2);

  // After unpair (node stopped, enabled still true), active -> inactive -> active must NOT call enteredForeground / restart.
  await app.press("id:unpair");
  await app.waitFor("text:stopped");
  expect(w.stopCalls).toBe(stopsBeforeStreamBg + 1);
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  expect(w.startCalls).toBe(2);
  expect(app.texts()).toContain("stopped");
});

test("network observer: first observation and same kind do nothing; every change of kind drops session once", async () => {
  const w = makeWorld({ startRunning: true });
  const app = await openProbe(w, {
    startRunning: true,
    storage: { "tailnet.enabled": "1" },
  });

  await app.waitFor("text:running · example.ts.net");
  expect(w.dropSessionCalls).toBe(0);

  // Repeating the initial unknown kind does nothing.
  await app.setNetworkState({ kind: "unknown", expensive: true });
  expect(w.dropSessionCalls).toBe(0);

  // First known network observation is not a path change.
  await app.setNetworkState({ kind: "wifi" });
  expect(w.dropSessionCalls).toBe(0);

  // Repeating wifi (with another property changed) does nothing.
  await app.setNetworkState({ kind: "wifi", expensive: true });
  expect(w.dropSessionCalls).toBe(0);

  // Every change of kind (wifi -> cellular -> wired -> other -> none -> wifi) notifies once.
  await app.setNetworkState({ kind: "cellular" });
  expect(w.dropSessionCalls).toBe(1);

  await app.setNetworkState({ kind: "cellular", constrained: true });
  expect(w.dropSessionCalls).toBe(1);

  await app.setNetworkState({ kind: "wired" });
  expect(w.dropSessionCalls).toBe(2);

  await app.setNetworkState({ kind: "other" });
  expect(w.dropSessionCalls).toBe(3);

  await app.setNetworkState({ kind: "none" });
  expect(w.dropSessionCalls).toBe(4);

  await app.setNetworkState({ kind: "none", expensive: false });
  expect(w.dropSessionCalls).toBe(4);

  await app.setNetworkState({ kind: "wifi" });
  expect(w.dropSessionCalls).toBe(5);
});
