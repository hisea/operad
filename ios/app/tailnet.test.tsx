// Headless tests of the tailnet node in the app (`nsh test tailnet.test.tsx`): the Settings group (the switch, the
// state, the login link opened only when it is https, Log out), a server on the tailnet reached through the node's
// loopback forwarder with its secret while another goes over the system's network, the node's stop in the background
// and its start on return with the connection reading again, and a change of network. Both `nsh-tailnet` and the
// server are stand-ins; the secret and the token are made-up words.
import { expect, test, type App, type StubRequest, type StubResponse } from "nsh/test";
import { openPhone } from "./test-app";
import { event, makeStandIn, routes, TOKEN, type StandIn } from "./stand-in";
import { pairLink } from "../../src/connection/link";
import { chat, message, task, taskDetail } from "../../desktop/test/fixtures";

const PROXY = "http://127.0.0.1:49999";
const SECRET = "test-secret";
const TAILNET_SERVER = "https://mac.example.ts.net";
const LOGIN = "https://login.tailscale.com/a/abc123";

interface Node {
  backend: string;
  authUrl: string | null;
  tailnet: string | null;
  starts: number;
  stops: number;
  logOuts: number;
  drops: number;
  /** While true, the forwarder never ends its next answer to the first check of the server (the list of projects); then it answers. */
  hangFirst: boolean;
  /** How many requests the forwarder let hang. */
  hung: number;
  /** The loopback forwarder was asked: what it was told to reach, and with which secret. */
  readonly via: Array<{ readonly target: string; readonly secret: string; readonly path: string }>;
}

const makeNode = (): Node => ({ backend: "Stopped", authUrl: null, tailnet: null, starts: 0, stops: 0, logOuts: 0, drops: 0, hangFirst: false, hung: 0, via: [] });

/** The server's routes at the forwarder: the same answers, only for a request that carries the secret and names the server. */
function proxied(w: StandIn, node: Node): Record<string, (request: StubRequest) => Promise<StubResponse>> {
  const found: Record<string, (request: StubRequest) => Promise<StubResponse>> = {};
  for (const [key, answer] of Object.entries(routes(w, PROXY))) {
    found[key] = async (request) => {
      const secret = request.headers["x-nsh-tailnet-secret"] ?? "";
      const target = request.headers["x-nsh-tailnet-target"] ?? "";
      node.via.push({ target, secret, path: new URL(request.url).pathname });
      if (secret !== SECRET) return { status: 403, body: "forbidden" };
      if (target !== TAILNET_SERVER) return { status: 400, body: "invalid target" };
      if (node.hangFirst && new URL(request.url).pathname === "/v1/projects") {
        node.hangFirst = false;
        node.hung += 1;
        return { body: {}, delay: 3_600_000 };
      }
      return await answer(request);
    };
  }
  return found;
}

interface Options {
  readonly storage?: Record<string, string>;
  readonly keychain?: Map<string, string>;
  readonly languages?: string[];
  readonly running?: boolean;
  readonly login?: string;
  readonly camera?: boolean;
  /** The node says it is still starting, so a request waits for it. */
  readonly starting?: boolean;
}

function openApp(w: StandIn, node: Node, options: Options = {}): Promise<App> {
  const keychain = options.keychain ?? new Map<string, string>();
  return openPhone("./tab-check.tsx", w, {
    keychain,
    clock: { time: Date.UTC(2026, 11, 19, 12, 0, 0) },
    storage: options.storage ?? null,
    network: { ...routes(w), ...proxied(w, node) },
    languages: options.languages,
    modules: {
      // A camera stand-in, when asked: the test sends what it reads.
      ...(options.camera === true ? { "nsh-qr": { "Scanner.prepare": () => "ready" } } : {}),
      "nsh-tailnet": {
        "Tailnet.isLinked": () => true,
        "Tailnet.start": () => {
          node.starts += 1;
          if (options.starting === true) node.backend = "Starting";
          else if (options.running === true) {
            node.backend = "Running";
            node.authUrl = null;
            node.tailnet = "example.ts.net";
          } else {
            node.backend = "NeedsLogin";
            node.authUrl = options.login ?? LOGIN;
          }
          return { proxyUrl: PROXY, secret: SECRET };
        },
        "Tailnet.status": () => ({ backendState: node.backend, authUrl: node.authUrl, tailnet: node.tailnet, error: null }),
        "Tailnet.stop": () => {
          node.stops += 1;
          node.backend = "Stopped";
          node.authUrl = null;
          node.tailnet = null;
        },
        "Tailnet.logOut": () => {
          node.logOuts += 1;
          node.backend = "Stopped";
          node.authUrl = null;
          node.tailnet = null;
        },
        "Tailnet.dropSession": () => {
          node.drops += 1;
        },
      },
    },
  });
}

/** A phone paired with the server on the tailnet, its node switched on. */
const onTailnet = (): { storage: Record<string, string>; keychain: Map<string, string> } => ({
  storage: { settings: JSON.stringify({ address: TAILNET_SERVER }), "tailnet.enabled": "1" },
  keychain: new Map([[TAILNET_SERVER, TOKEN]]),
});

const inboxOf = (title: string) => () => ({ body: { items: [{ kind: "task", task: task("t1", { title, reason: "Waiting for acceptance" }) }] } });

async function goToSettings(app: App): Promise<void> {
  await app.waitFor("id:inbox");
  await app.press("id:go:settings");
  await app.waitFor("id:section:tailnet");
}

test("Settings has the node's group: the switch, the state word, the login link opened only when it is https, and Log out", async () => {
  const node = makeNode();
  const app = await openApp(makeStandIn(), node, { storage: { settings: JSON.stringify({ address: "http://stand-in.local:8766" }) }, keychain: new Map([["http://stand-in.local:8766", TOKEN]]) });
  await goToSettings(app);
  for (const line of ["Tailnet node", "Stopped", "Runs the node in this app. It stops when the app goes to the background and starts again when you return."]) expect(app.texts()).toContain(line);
  // Nothing to log out of while the node is stopped, nor while it waits for a login.
  expect(app.shows("id:tailnet-logout")).toBe(false);
  expect(app.accessibility("id:tailnet-switch")?.checked).toBe("false");
  expect(node.starts).toBe(0);
  // On: the node starts, waits for a login, and the link is shown, not opened.
  await app.press("id:tailnet-switch");
  await app.waitFor("id:tailnet-login");
  expect(app.texts()).toContain("Needs login");
  expect(app.texts()).toContain(LOGIN);
  expect(app.openedUrls()).toEqual([]);
  expect(app.storage()["tailnet.enabled"]).toBe("1");
  // Pressing the row opens the https link.
  await app.press("id:tailnet-login");
  expect(app.openedUrls()).toEqual([LOGIN]);
  // The login is done: running, with the tailnet's name, and no login row.
  node.backend = "Running";
  node.authUrl = null;
  node.tailnet = "example.ts.net";
  await app.clock?.runFor(500);
  await app.waitFor("id:tailnet-name");
  expect(app.texts()).toContain("Running");
  expect(app.texts()).toContain("example.ts.net");
  expect(app.shows("id:tailnet-login")).toBe(false);
  expect(app.texts()).toContain("Log out");
  // Off stops the node and keeps its login; Log out forgets it.
  await app.press("id:tailnet-switch");
  await app.waitFor("text:Stopped");
  expect(node.backend).toBe("Stopped");
  expect(app.storage()["tailnet.enabled"]).toBe("0");
  // The node ran, so its login is kept while it is stopped: Log out is still there, and forgets it.
  expect(app.storage()["tailnet.login"]).toBe("1");
  await app.press("id:tailnet-logout");
  await app.waitUntil(() => node.logOuts === 1 && !app.shows("id:tailnet-logout"));
  expect(app.storage()["tailnet.login"]).toBeUndefined();
});

test("Log out of a running node asks the node to forget its login", async () => {
  const node = makeNode();
  const { storage, keychain } = onTailnet();
  const app = await openApp(makeStandIn(), node, { storage, keychain, running: true });
  await goToSettings(app);
  await app.waitFor("id:tailnet-logout");
  await app.press("id:tailnet-logout");
  await app.waitUntil(() => node.logOuts === 1);
});

test("a login link that is not https is shown and never opened", async () => {
  const node = makeNode();
  const app = await openApp(makeStandIn(), node, { storage: { settings: JSON.stringify({ address: "http://stand-in.local:8766" }) }, keychain: new Map([["http://stand-in.local:8766", TOKEN]]), login: "http://login.tailscale.test/a/abc123" });
  await goToSettings(app);
  await app.press("id:tailnet-switch");
  await app.waitFor("id:tailnet-login");
  await app.press("id:tailnet-login");
  expect(app.openedUrls()).toEqual([]);
});

test("a server on the tailnet is reached through the node with its secret, and the app reads it after the node started", async () => {
  const w = makeStandIn();
  w.inbox = inboxOf("Over the tailnet");
  const node = makeNode();
  const { storage, keychain } = onTailnet();
  const app = await openApp(w, node, { storage, keychain, running: true });
  await app.waitFor("text:Over the tailnet");
  expect(node.starts).toBe(1);
  expect(node.via.length).toBeGreaterThan(0);
  for (const seen of node.via) expect(seen).toMatchObject({ target: TAILNET_SERVER, secret: SECRET });
  expect(node.via.some((seen) => seen.path === "/v1/inbox")).toBe(true);
  // The change stream goes through it too.
  expect(node.via.some((seen) => seen.path.endsWith("/events"))).toBe(true);
});

test("a server on the local network does not go through the node", async () => {
  const w = makeStandIn();
  w.inbox = inboxOf("On the same network");
  const node = makeNode();
  const app = await openApp(w, node, { storage: { settings: JSON.stringify({ address: "http://stand-in.local:8766" }), "tailnet.enabled": "1" }, keychain: new Map([["http://stand-in.local:8766", TOKEN]]), running: true });
  await app.waitFor("text:On the same network");
  expect(node.via).toEqual([]);
});

test("the node stops when the app goes to the background and starts on return, and the connection reads again and opens its stream again", async () => {
  const w = makeStandIn();
  let title = "Before";
  w.inbox = () => inboxOf(title)();
  w.streams.push({ body: "", parts: [] });
  const node = makeNode();
  const { storage, keychain } = onTailnet();
  const app = await openApp(w, node, { storage, keychain, running: true });
  await app.waitFor("text:Before");
  const events = (): number => node.via.filter((seen) => seen.path.endsWith("/events")).length;
  const first = events();
  expect(first).toBeGreaterThan(0);
  await app.setLifecycle("inactive");
  await app.setLifecycle("background");
  await app.waitUntil(() => node.backend === "Stopped");
  title = "After";
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  await app.waitUntil(() => node.starts === 2);
  await app.waitFor("text:After");
  await app.waitUntil(() => events() > first);
});

test("a change of network reads again and opens the stream again, without a restart of the app", async () => {
  const w = makeStandIn();
  let title = "Before";
  w.inbox = () => inboxOf(title)();
  const node = makeNode();
  const { storage, keychain } = onTailnet();
  const app = await openApp(w, node, { storage, keychain, running: true });
  await app.setNetworkState({ kind: "wifi" });
  await app.waitFor("text:Before");
  const events = (): number => node.via.filter((seen) => seen.path.endsWith("/events")).length;
  const first = events();
  title = "On cellular";
  await app.setNetworkState({ kind: "cellular" });
  await app.waitFor("text:On cellular");
  await app.waitUntil(() => events() > first);
});

test("a request to a tailnet address while the node is off says so in the words of the table", async () => {
  const w = makeStandIn();
  const node = makeNode();
  const app = await openApp(w, node);
  await app.waitFor("id:pair");
  await app.type("id:address", TAILNET_SERVER);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
  await app.waitFor("id:pair-problem");
  expect(app.texts().some((line) => line.endsWith("the tailnet node is off, so mac.example.ts.net cannot be reached"))).toBe(true);
});

test("in Chinese the group's words and the node's refusal are Chinese", async () => {
  const w = makeStandIn();
  const node = makeNode();
  const app = await openApp(w, node, { languages: ["zh-Hans"] });
  await app.waitFor("id:pair");
  await app.type("id:address", TAILNET_SERVER);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
  await app.waitFor("id:pair-problem");
  expect(app.texts().some((line) => line.endsWith("tailnet 节点已关闭，无法连接 mac.example.ts.net"))).toBe(true);
});

test("Settings in Chinese and in the dark theme", async () => {
  const node = makeNode();
  const base = { settings: JSON.stringify({ address: "http://stand-in.local:8766" }) };
  const keychain = new Map([["http://stand-in.local:8766", TOKEN]]);
  const app = await openApp(makeStandIn(), node, { storage: { ...base, theme: "dark" }, keychain, languages: ["zh-Hans"] });
  await goToSettings(app);
  for (const line of ["Tailnet 节点", "已停止", "在此应用中运行节点。应用进入后台时会停止，回到前台时重新启动。"]) expect(app.texts()).toContain(line);
  expect(JSON.stringify(app.viewStyle("id:settings")).toLowerCase()).toContain("#1c1c21");
  await app.press("id:tailnet-switch");
  await app.waitFor("id:tailnet-login");
  expect(app.texts()).toContain("需要登录");
  expect(app.texts()).toContain("登录");
});

test("the stand-in's events reach the forwarder too", async () => {
  // A change that comes over the stream while the app is on the tailnet is read through the node.
  const w = makeStandIn();
  let title = "One";
  w.inbox = () => inboxOf(title)();
  w.streams.push({ body: "", parts: [{ body: event(1, { type: "task", task: "t1", owner: { type: "project", id: "p1" } }), delay: 5_000 }] });
  const node = makeNode();
  const { storage, keychain } = onTailnet();
  const app = await openApp(w, node, { storage, keychain, running: true });
  await app.waitFor("text:One");
  title = "Two";
  await app.clock?.runFor(5_000);
  await app.waitFor("text:Two");
  for (const seen of node.via) expect(seen.secret).toBe(SECRET);
});

test("a chat's read and its event stream go through the node, with its secret and the target header", async () => {
  const w = makeStandIn();
  const summary = task("t1", { title: "Over the tailnet", state: "working", step: "work", model: "anthropic/sonnet" });
  w.inbox = () => ({ body: { items: [{ kind: "task", task: summary }] } });
  w.chats["chat-t1"] = chat({
    id: "chat-t1",
    kind: "task",
    owner: "t1",
    task: summary,
    messages: [message("m1", "Do the work", { from: "person" })],
  });
  w.details["t1"] = taskDetail(summary);
  const node = makeNode();
  const { storage, keychain } = onTailnet();
  const app = await openApp(w, node, { storage, keychain, running: true });
  await app.waitFor("id:row:task:t1");
  await app.press("id:row:task:t1");
  await app.waitFor("id:task-page");
  await app.waitFor("text:Do the work");
  await app.waitUntil(() => w.chatOpened.length > 0);
  const reads = node.via.filter((seen) => seen.path === "/v1/chats/chat-t1");
  const stream = node.via.filter((seen) => seen.path === "/v1/chats/chat-t1/events");
  expect(reads.length).toBeGreaterThan(0);
  expect(stream.length).toBeGreaterThan(0);
  for (const seen of [...reads, ...stream]) expect(seen).toMatchObject({ target: TAILNET_SERVER, secret: SECRET });
  expect(w.seen.every((header) => header === `Bearer ${TOKEN}`)).toBe(true);
});

// A request through the node that never ends, or waits for a node that does not run, must end at once when the node comes up,
// the network changes or the app comes back, not at its limit.
test("the node coming up ends the wait of the app and it asks again at once, not at the next retry", async () => {
  const w = makeStandIn();
  w.inbox = inboxOf("After the node came up");
  const node = makeNode();
  const { storage, keychain } = onTailnet();
  const app = await openApp(w, node, { storage, keychain });
  await app.waitFor("id:inbox");
  expect(app.shows("id:pair")).toBe(false);
  // The node waits for a login for longer than a request waits for it: the app shows what it has and its next retry is not near.
  await app.clock?.runFor(20_000);
  await app.waitFor("id:reconnecting");
  expect(app.shows("text:After the node came up")).toBe(false);
  node.backend = "Running";
  node.authUrl = null;
  node.tailnet = "example.ts.net";
  await app.clock?.runFor(1_000);
  expect(app.shows("text:After the node came up")).toBe(true);
});

test("a change of network ends a request that hangs and the app asks again at once", async () => {
  const w = makeStandIn();
  w.inbox = inboxOf("On cellular");
  const node = makeNode();
  node.hangFirst = true;
  const { storage, keychain } = onTailnet();
  const app = await openApp(w, node, { storage, keychain, running: true });
  await app.waitUntil(() => node.hung === 1);
  expect(app.shows("text:On cellular")).toBe(false);
  await app.setNetworkState({ kind: "cellular" });
  await app.clock?.runFor(500);
  await app.waitFor("text:On cellular");
});

test("the way back from the background ends a request that hangs and the app asks again at once", async () => {
  const w = makeStandIn();
  w.inbox = inboxOf("Back again");
  const node = makeNode();
  node.hangFirst = true;
  const { storage, keychain } = onTailnet();
  const app = await openApp(w, node, { storage, keychain, running: true });
  await app.waitUntil(() => node.hung === 1);
  await app.setLifecycle("inactive");
  await app.setLifecycle("background");
  await app.waitUntil(() => node.backend === "Stopped");
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  await app.clock?.runFor(500);
  await app.waitFor("text:Back again");
});

test("Unpair stops the node and keeps the person's choice; pairing again starts it", async () => {
  const w = makeStandIn();
  w.inbox = inboxOf("Over the tailnet");
  const node = makeNode();
  const { storage, keychain } = onTailnet();
  const app = await openApp(w, node, { storage, keychain, running: true });
  await goToSettings(app);
  await app.press("id:unpair");
  await app.waitFor("id:pair");
  await app.waitUntil(() => node.backend === "Stopped");
  expect(app.storage()["tailnet.enabled"]).toBe("1");
  await app.type("id:address", TAILNET_SERVER);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
  await app.waitFor("text:Over the tailnet");
  expect(node.starts).toBe(2);
});

// Pair: a new phone switches the node on and logs in there.

/** How many times the server was asked for its projects through the node: once to check a pairing, once more when it is taken. */
const asked = (node: Node): number => node.via.filter((seen) => seen.path === "/v1/projects").length;

async function onPair(node: Node, options: Options = {}, w: StandIn = makeStandIn()): Promise<App> {
  const app = await openApp(w, node, options);
  await app.waitFor("id:pair");
  return app;
}

async function typePairing(app: App, token: string = TOKEN): Promise<void> {
  await app.type("id:address", TAILNET_SERVER);
  await app.type("id:token", token);
}

async function switchOn(app: App): Promise<void> {
  await app.press("id:tailnet-switch");
  await app.waitFor("id:tailnet-login");
}

async function switchOff(app: App): Promise<void> {
  await app.press("id:tailnet-switch");
  await app.waitFor("text:Stopped");
}

/** The login is done in the browser: the node runs at its next look. */
async function loggedIn(app: App, node: Node): Promise<void> {
  node.backend = "Running";
  node.authUrl = null;
  node.tailnet = "example.ts.net";
  await app.clock?.runFor(500);
}

const offLine = (app: App): boolean => app.texts().some((line) => line.endsWith("the tailnet node is off, so mac.example.ts.net cannot be reached"));

test("Pair has the node's group only for a .ts.net address while the node does not run", async () => {
  const app = await onPair(makeNode());
  for (const other of ["http://192.168.1.20:8766", "http://mac.local:8766", "https://example.com", "https://mac.example.ts.ne"]) {
    await app.clear("id:address");
    await app.type("id:address", other);
    expect(app.shows("id:pair-node")).toBe(false);
    expect(app.shows("id:section:tailnet")).toBe(false);
  }
  await app.clear("id:address");
  await app.type("id:address", TAILNET_SERVER);
  expect(app.shows("id:section:tailnet")).toBe(true);
  expect(app.texts()).toContain("Tailnet node");
  expect(app.texts()).toContain("Stopped");
  // Another address again: it goes.
  await app.clear("id:address");
  await app.type("id:address", "http://192.168.1.20:8766");
  expect(app.shows("id:section:tailnet")).toBe(false);
});

test("on Pair the group has no Log out, also when the node keeps a login", async () => {
  const app = await onPair(makeNode(), { storage: { "tailnet.login": "1" } });
  await app.type("id:address", TAILNET_SERVER);
  expect(app.shows("id:section:tailnet")).toBe(true);
  expect(app.shows("id:tailnet-logout")).toBe(false);
});

test("on Pair: the switch, the login, and once the node runs the pairing is made by itself", async () => {
  const w = makeStandIn();
  w.inbox = inboxOf("Paired over the tailnet");
  const node = makeNode();
  const keychain = new Map<string, string>();
  const app = await onPair(node, { keychain }, w);
  await typePairing(app);
  await app.press("id:pair-button");
  await app.waitFor("id:pair-problem");
  expect(offLine(app)).toBe(true);
  expect(keychain.size).toBe(0);
  // The switch on: the line of the node goes and the login row comes.
  await switchOn(app);
  expect(app.shows("id:pair-problem")).toBe(false);
  await app.press("id:tailnet-login");
  expect(app.openedUrls()).toEqual([LOGIN]);
  expect(asked(node)).toBe(0);
  await loggedIn(app, node);
  await app.waitFor("text:Paired over the tailnet");
  expect(keychain.get(TAILNET_SERVER)).toBe(TOKEN);
  // One attempt: its check, and the list of projects once it is taken.
  expect(asked(node)).toBe(2);
});

test("a field changed while the node was off: nothing is tried by itself", async () => {
  const node = makeNode();
  const app = await onPair(node);
  await typePairing(app);
  await app.press("id:pair-button");
  await app.waitFor("id:pair-problem");
  await app.type("id:token", "x");
  await switchOn(app);
  await loggedIn(app, node);
  await app.waitFor("text:Running");
  expect(asked(node)).toBe(0);
  // The group stays until the pairing is done, though the node runs now.
  expect(app.shows("id:section:tailnet")).toBe(true);
});

test("a refused token is not tried again by itself", async () => {
  const node = makeNode();
  const app = await onPair(node);
  await typePairing(app, "a-wrong-token");
  await app.press("id:pair-button");
  await switchOn(app);
  await loggedIn(app, node);
  await app.waitFor("text:the token is not known");
  expect(asked(node)).toBe(1);
  await switchOff(app);
  await switchOn(app);
  await loggedIn(app, node);
  expect(asked(node)).toBe(1);
  expect(app.shows("id:pair")).toBe(true);
});

test("the page makes one attempt by itself, never a second", async () => {
  const node = makeNode();
  const app = await onPair(node);
  await typePairing(app, "a-wrong-token");
  await app.press("id:pair-button");
  await switchOn(app);
  await loggedIn(app, node);
  await app.waitFor("text:the token is not known");
  // Off, and the person presses Pair: that attempt fails for the node too, but the page has had its turn.
  await switchOff(app);
  await app.press("id:pair-button");
  await app.waitUntil(() => offLine(app));
  await switchOn(app);
  await loggedIn(app, node);
  expect(asked(node)).toBe(1);
});

test("with the switch on, an attempt that failed while the node waited for the login shows no line and is made once it runs", async () => {
  const w = makeStandIn();
  w.inbox = inboxOf("Paired after the wait");
  const node = makeNode();
  const app = await onPair(node, {}, w);
  await typePairing(app);
  await switchOn(app);
  await app.press("id:pair-button");
  expect(app.enabled("id:pair-button")).toBe(true);
  // The switch is on: no line says the node is off.
  expect(app.shows("id:pair-problem")).toBe(false);
  await loggedIn(app, node);
  await app.waitFor("text:Paired after the wait");
});

test("a failed attempt puts the keyboard away and brings the node's group into view", async () => {
  const app = await onPair(makeNode());
  await typePairing(app);
  // The keyboard is up and the page is short.
  await app.setKeyboardHeight(460);
  expect(app.layout("id:tailnet-switch")?.clipped).toBe(true);
  await app.press("id:pair-button");
  await app.waitFor("id:pair-problem");
  expect(app.layout("id:tailnet-switch")?.clipped).toBe(false);
  expect(app.layout("id:pair-problem")?.clipped).toBe(false);
  // No field has the focus any more: a key changes nothing.
  await app.keyboard.press("z");
  expect(app.value("id:token")).toBe(TOKEN);
});

test("a code scanned while the node is off fills the fields and pairs after the login", async () => {
  const w = makeStandIn();
  w.inbox = inboxOf("Scanned over the tailnet");
  const node = makeNode();
  const keychain = new Map<string, string>();
  const app = await onPair(node, { keychain, camera: true }, w);
  await app.waitFor("id:camera");
  const code = { text: pairLink(TAILNET_SERVER, TOKEN) };
  await app.nativeEvent("id:camera", "scan", code);
  await app.waitFor("id:section:tailnet");
  expect(app.value("id:address")).toBe(TAILNET_SERVER);
  expect(app.value("id:token")).toBe(TOKEN);
  expect(offLine(app)).toBe(true);
  expect(keychain.size).toBe(0);
  expect(JSON.stringify(app.storage())).not.toContain(TOKEN);
  await switchOn(app);
  await loggedIn(app, node);
  await app.waitFor("text:Scanned over the tailnet");
  expect(keychain.get(TAILNET_SERVER)).toBe(TOKEN);
});

test("a scanned code of a LAN address leaves the fields empty", async () => {
  const app = await onPair(makeNode(), { camera: true });
  await app.waitFor("id:camera");
  await app.nativeEvent("id:camera", "scan", { text: pairLink("http://192.168.1.20:8766", TOKEN) });
  await app.waitFor("id:pair-problem");
  expect(app.value("id:address")).toBe("");
  expect(app.shows("id:section:tailnet")).toBe(false);
});

test("a refused token is not tried again when the camera reads the same code once more", async () => {
  const node = makeNode();
  const app = await onPair(node, { camera: true });
  await app.waitFor("id:camera");
  const code = { text: pairLink(TAILNET_SERVER, "a-wrong-token") };
  await app.nativeEvent("id:camera", "scan", code);
  await switchOn(app);
  await loggedIn(app, node);
  await app.waitFor("text:the token is not known");
  await app.nativeEvent("id:camera", "scan", code);
  expect(asked(node)).toBe(1);
});

test("a field changed while the attempt still waits for the node: nothing is tried by itself", async () => {
  const node = makeNode();
  const app = await onPair(node, { starting: true });
  await typePairing(app);
  await app.press("id:tailnet-switch");
  await app.press("id:pair-button");
  await app.type("id:token", "x");
  // The node asks for a login: the attempt that waited for it fails.
  node.backend = "NeedsLogin";
  node.authUrl = LOGIN;
  await app.clock?.runFor(500);
  await app.waitFor("id:tailnet-login");
  await loggedIn(app, node);
  await app.waitFor("text:Running");
  expect(asked(node)).toBe(0);
});

test("the background and back: the fields, the group and the waiting attempt are still there", async () => {
  const w = makeStandIn();
  w.inbox = inboxOf("Paired after the browser");
  const node = makeNode();
  const app = await onPair(node, {}, w);
  await typePairing(app);
  await app.press("id:pair-button");
  await switchOn(app);
  await app.press("id:tailnet-login");
  await app.setLifecycle("inactive");
  await app.setLifecycle("background");
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  expect(app.value("id:address")).toBe(TAILNET_SERVER);
  expect(app.value("id:token")).toBe(TOKEN);
  expect(app.shows("id:section:tailnet")).toBe(true);
  expect(asked(node)).toBe(0);
  await loggedIn(app, node);
  await app.waitFor("text:Paired after the browser");
});

test("a node that comes to run while the app is away pairs only when the app is in front again", async () => {
  const w = makeStandIn();
  w.inbox = inboxOf("Paired in front");
  const node = makeNode();
  const app = await onPair(node, {}, w);
  await typePairing(app);
  await app.press("id:pair-button");
  await switchOn(app);
  await app.setLifecycle("inactive");
  await loggedIn(app, node);
  expect(asked(node)).toBe(0);
  await app.setLifecycle("active");
  await app.waitFor("text:Paired in front");
});

for (const when of ["opens", "runs"] as const) {
  test(`a refused token stops the node, when the app ${when}`, async () => {
    const w = makeStandIn();
    w.inbox = inboxOf("Over the tailnet");
    w.refuse = when === "opens";
    const node = makeNode();
    const { storage, keychain } = onTailnet();
    const app = await openApp(w, node, { storage, keychain, running: true });
    if (when === "runs") {
      await app.waitFor("text:Over the tailnet");
      w.refuse = true;
      await app.setNetworkState({ kind: "cellular" });
      await app.clock?.runFor(500);
    }
    await app.waitFor("id:pair");
    await app.waitUntil(() => node.backend === "Stopped");
    expect(app.storage()["tailnet.enabled"]).toBe("1");
  });
}
