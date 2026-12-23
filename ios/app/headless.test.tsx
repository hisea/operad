// Headless tests of the app (`nsh test headless.test.tsx`): pairing, the Inbox
// in its states and themes, the way back from the background, a refused token.
// The server is a stand-in (./stand-in.ts) and the keychain a map.
import { expect, test, type App } from "nsh/test";
import { openPhone } from "./test-app";
import { event, makeStandIn, OTHER_SERVER, routes, SERVER, TOKEN, type StandIn } from "./stand-in";
import { task, taskDetail } from "../../desktop/test/fixtures";

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const MINUTE = 60_000;

interface Options {
  readonly storage?: Record<string, string>;
  readonly keychain?: Map<string, string>;
  readonly languages?: string[];
  /** Another server the stand-in answers for. */
  readonly also?: string;
}

function openApp(w: StandIn, options: Options = {}): Promise<App> {
  const keychain = options.keychain ?? new Map<string, string>();
  return openPhone("./App.tsx", w, {
    keychain,
    clock: { time: NOW },
    storage: options.storage ?? null,
    network: { ...routes(w), ...(options.also === undefined ? {} : routes(w, options.also)) },
    languages: options.languages,
  });
}

/** A phone that is paired with the stand-in: the address in storage and the token in the keychain. */
const paired = (extra: Record<string, string> = {}): { storage: Record<string, string>; keychain: Map<string, string> } => ({
  storage: { settings: JSON.stringify({ address: SERVER }), ...extra },
  keychain: new Map([[SERVER, TOKEN]]),
});

const waitingItems = () => ({
  items: [
    {
      kind: "question",
      chat: "chat-t1",
      question: { id: "q1", text: "What should the app do with the chats it already shows?", askedAt: NOW - 2 * MINUTE },
      task: task("t1", { title: "Phone: pair again after a token is revoked", state: "working", step: "work", updatedAt: NOW - 2 * MINUTE }),
    },
    { kind: "task", task: task("t2", { title: "Desktop on nsh: the native module", reason: "Waiting for acceptance, checks passed", updatedAt: NOW - 9 * MINUTE }) },
    { kind: "task", task: task("t3", { title: "Telegram: send a long report as one message", owner: { type: "bot", id: "b1" }, reason: "Checks failed", updatedAt: NOW - 31 * MINUTE }) },
  ],
});

/** A stand-in that has the three rows of the Main board waiting. */
function withWaiting(): StandIn {
  const w = makeStandIn();
  w.inbox = () => ({ body: waitingItems() });
  w.queued = [task("t4", { title: "Queued after t2", state: "queued", reason: "waiting for t2" })];
  w.details["t3"] = taskDetail(task("t3", { state: "pending" }), { check: { passed: false, current: true } });
  return w;
}

const startsWith = (app: App, text: string): boolean => app.texts().some((line) => line.startsWith(text));

test("a typed address and token pair: the token goes to the keychain and the address to storage, then the Inbox shows", async () => {
  const w = withWaiting();
  const keychain = new Map<string, string>();
  const app = await openApp(w, { keychain });
  await app.waitFor("id:pair");
  expect(app.texts()).toContain("Pair");
  expect(app.shows("id:camera")).toBe(false);
  expect(app.enabled("id:pair-button")).toBe(false);
  await app.type("id:address", SERVER);
  await app.type("id:token", TOKEN);
  expect(app.enabled("id:pair-button")).toBe(true);
  await app.press("id:pair-button");
  await app.waitFor("id:inbox");
  expect(keychain.get(SERVER)).toBe(TOKEN);
  expect(JSON.parse(app.storage()["settings"] ?? "{}")).toEqual({ address: SERVER });
  await app.waitFor("text:Phone: pair again after a token is revoked");
  // The token reached only the stand-in's /v1/ paths, and the Pair page is gone.
  expect(w.seen.every((header) => header === `Bearer ${TOKEN}`)).toBe(true);
  expect(app.shows("id:pair")).toBe(false);
  // Two groups with their counts; each row has its title, its time, its text and its step bars.
  expect(startsWith(app, "operad")).toBe(true);
  expect(startsWith(app, "Telegram")).toBe(true);
  expect(app.texts()).toContain("2m");
  expect(app.texts()).toContain("9m");
  expect(app.texts()).toContain("31m");
  expect(app.texts()).toContain("What should the app do with the chats it already shows?");
  await app.waitFor("text:1 task waits for this");
  expect(app.count("id:steps:t1")).toBe(1);
  expect(app.shows("id:bar:bad")).toBe(true);
  expect(app.shows("id:reconnecting")).toBe(false);
  expect(app.count("id:icon:state-asking")).toBe(1);
  expect(app.count("id:icon:state-failed")).toBe(1);
  expect(app.count("id:icon:state-pending")).toBe(1);
});

test("a wrong token shows the server's line on Pair and keeps nothing", async () => {
  const w = withWaiting();
  const keychain = new Map<string, string>();
  const app = await openApp(w, { keychain });
  await app.waitFor("id:pair");
  await app.type("id:address", SERVER);
  await app.type("id:token", "wrong");
  await app.press("id:pair-button");
  await app.waitFor("id:pair-problem");
  expect(app.texts()).toContain("the token is not known");
  expect(keychain.size).toBe(0);
  expect(app.storage()["settings"]).toBeUndefined();
  expect(app.value("id:token")).toBe("wrong");
});

test("what the earlier operad's app left in the keychain is not read: the phone opens unpaired and leaves it", async () => {
  const asked: string[] = [];
  // Items by service and account. The earlier app had this app's id, so it can see them.
  const items = new Map([["io.operad.ios.operad token", "the earlier app's token"]]);
  const app = await openPhone("./App.tsx", withWaiting(), {
    storage: { settings: JSON.stringify({ address: SERVER }) },
    modules: {
      "nsh-keychain": {
        "Keychain.get": (service: string, account: string) => {
          asked.push(service);
          return items.get(`${service} ${account}`) ?? null;
        },
        "Keychain.set": (service: string, account: string, value: string) => void items.set(`${service} ${account}`, value),
        "Keychain.delete": (service: string, account: string) => void items.delete(`${service} ${account}`),
      },
    },
  });
  await app.waitFor("id:pair");
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.every((service) => service === "io.operad.ios")).toBe(true);
  expect([...items.keys()]).toEqual(["io.operad.ios.operad token"]);
});

const PLAIN_HTTP ="Plain HTTP works only for an address on this network: a private IP address, a .local name or a name without a dot. Use https for this address.";

test("plain HTTP to an address beyond this network is refused on Pair, and nothing is sent or kept", async () => {
  const w = withWaiting();
  const stored = "http://mac.tail1.ts.net";
  const keychain = new Map<string, string>();
  const app = await openApp(w, { keychain, also: stored });
  await app.waitFor("id:pair");
  await app.type("id:address", stored);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
  await app.waitFor(`text:${PLAIN_HTTP}`);
  expect(w.seen).toEqual([]);
  expect(keychain.size).toBe(0);
  expect(app.storage()["settings"]).toBeUndefined();
});

test("a saved address beyond this network in plain HTTP gets no request: Pair says why, in Chinese too, and the token stays", async () => {
  for (const [languages, line] of [
    [["en-US"], PLAIN_HTTP],
    [["zh-Hans-CN"], "HTTP 只能用于本网络里的地址：私有 IP、.local 名字，或不带点的名字。这个地址请用 https。"],
  ] as const) {
    const w = withWaiting();
    const stored = "http://100.64.0.2:8766";
    const keychain = new Map([[stored, TOKEN]]);
    const app = await openApp(w, { storage: { settings: JSON.stringify({ address: stored }) }, keychain, also: stored, languages: [...languages] });
    await app.waitFor(`text:${line}`);
    expect(app.shows("id:pair")).toBe(true);
    expect(app.shows("id:reconnecting")).toBe(false);
    expect(w.seen).toEqual([]);
    expect(keychain.get(stored)).toBe(TOKEN);
    expect(JSON.parse(app.storage()["settings"] ?? "{}")).toEqual({ address: stored });
    app.dispose();
  }
});

test("an app that is paired opens on the Inbox without pairing, and a row opens an empty page with its title", async () => {
  const w = withWaiting();
  const app = await openApp(w, paired());
  await app.waitFor("text:Telegram: send a long report as one message");
  expect(app.shows("id:pair")).toBe(false);
  expect(app.texts()).toContain("Inbox");
  await app.press("id:row:task:t2");
  await app.waitFor("id:task-page");
  expect(app.texts()).toContain("Desktop on nsh: the native module");
  expect(app.texts()).toContain("t2");
  await app.press("id:back");
  await app.waitFor("id:inbox-list");
  expect(app.shows("id:task-page")).toBe(false);
  expect(app.texts()).toContain("Telegram: send a long report as one message");
});

test("with nothing waiting the Inbox says so and lists the working tasks", async () => {
  const w = makeStandIn();
  w.working = [
    task("w1", { title: "Phone: pair again after a token is revoked", state: "working", step: "work", model: "anthropic/sonnet" }),
    task("w2", { title: "Review of Desktop on nsh", state: "working", step: "review", model: "deepseek-v4.1-flash" }),
  ];
  const app = await openApp(w, paired());
  await app.waitFor("id:inbox-empty");
  expect(app.texts()).toContain("Nothing waits for you");
  expect(app.texts()).not.toContain("Nothing here");
  await app.waitFor("id:group:working");
  expect(startsWith(app, "Working")).toBe(true);
  expect(app.texts()).toContain("sonnet, Working");
  expect(app.texts()).toContain("Review of Desktop on nsh");
  await app.press("id:working:w1");
  await app.waitFor("id:task-page");
  expect(app.texts()).toContain("Phone: pair again after a token is revoked");
});

test("a running link's time in the Inbox follows the manual clock", async () => {
  const w = makeStandIn();
  const started = NOW - 30_000;
  w.working = [task("w1", { title: "Running chain", state: "working", step: "work", progress: [{ kind: "Code", doer: "agent", state: "running", runs: 1, failures: 0, sentBack: 0, startedAt: started }] })];
  const app = await openApp(w, paired());
  await app.waitFor("text:Code · 30s");
  if (app.clock === null) throw new Error("the test needs a clock");
  await app.clock.runFor(500);
  await app.waitFor("text:Code · 31s");
});

test("the change stream ending shows Reconnecting… with the hollow dot, the rows stay, and the line goes when the stream is live again", async () => {
  const w = withWaiting();
  w.streams.push({ body: "", end: true });
  const app = await openApp(w, paired());
  await app.waitFor("id:reconnecting");
  expect(app.texts()).toContain("Reconnecting…");
  expect(app.texts()).toContain("Telegram: send a long report as one message");
  if (app.clock === null) throw new Error("the test needs a clock");
  await app.clock.runFor(500);
  await app.waitUntil(() => !app.shows("id:reconnecting"));
  expect(w.opened.length).toBe(2);
});

test("a phone with no network shows Reconnecting… and the line goes when the network is back", async () => {
  const w = withWaiting();
  const app = await openApp(w, paired());
  await app.waitFor("text:Telegram: send a long report as one message");
  expect(app.shows("id:reconnecting")).toBe(false);
  await app.setNetworkState({ kind: "none" });
  await app.waitFor("id:reconnecting");
  expect(app.texts()).toContain("Telegram: send a long report as one message");
  await app.setNetworkState({ kind: "wifi" });
  await app.waitUntil(() => !app.shows("id:reconnecting"));
});

test("a change on the stream reads the Inbox again", async () => {
  const w = withWaiting();
  w.streams.push({ body: "", parts: [{ body: event(1, { type: "task", task: "t9", owner: { type: "project", id: "p1" } }), delay: 5_000 }] });
  const app = await openApp(w, paired());
  await app.waitFor("text:Telegram: send a long report as one message");
  const before = w.inboxReads;
  w.inbox = () => ({ body: { items: [{ kind: "task", task: task("t9", { title: "A new task", reason: "Waiting for acceptance", updatedAt: NOW }) }] } });
  if (app.clock === null) throw new Error("the test needs a clock");
  await app.clock.runFor(5_000);
  await app.waitFor("text:A new task");
  expect(w.inboxReads).toBeGreaterThan(before);
  expect(app.shows("text:Telegram: send a long report as one message")).toBe(false);
});

test("coming back from the background reads the Inbox again and opens the stream again", async () => {
  const w = withWaiting();
  const app = await openApp(w, paired());
  await app.waitFor("text:Telegram: send a long report as one message");
  await app.waitUntil(() => w.opened.length >= 1);
  const reads = w.inboxReads;
  const opens = w.opened.length;
  w.inbox = () => ({ body: { items: [{ kind: "task", task: task("t8", { title: "Done while away", reason: "Waiting for acceptance", updatedAt: NOW }) }] } });
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  await app.waitFor("text:Done while away");
  expect(w.inboxReads).toBeGreaterThan(reads);
  expect(w.opened.length).toBeGreaterThan(opens);
});

test("a 401 on a read clears the keychain and storage and returns to Pair with the server's line", async () => {
  const w = withWaiting();
  const { storage, keychain } = paired();
  w.streams.push({ body: "", parts: [{ body: event(1, { type: "task", task: "t2", owner: { type: "project", id: "p1" } }), delay: 5_000 }] });
  const app = await openApp(w, { storage, keychain });
  await app.waitFor("text:Telegram: send a long report as one message");
  w.refuse = true;
  if (app.clock === null) throw new Error("the test needs a clock");
  await app.clock.runFor(5_000);
  await app.waitFor("id:pair");
  expect(keychain.has(SERVER)).toBe(false);
  expect(app.storage()["settings"]).toBeUndefined();
  expect(app.texts()).toContain("the token is not known");
  expect(app.shows("id:inbox")).toBe(false);
});

test("a saved token the server refuses at the start goes, and the app opens on Pair", async () => {
  const w = withWaiting();
  const keychain = new Map([[SERVER, "revoked"]]);
  const app = await openApp(w, { storage: { settings: JSON.stringify({ address: SERVER }) }, keychain });
  await app.waitFor("id:pair");
  expect(keychain.has(SERVER)).toBe(false);
  expect(app.storage()["settings"]).toBeUndefined();
  expect(app.texts()).toContain("the token is not known");
});

test("a server that does not answer at the start leaves the Inbox with Reconnecting…, and the app asks again", async () => {
  const w = withWaiting();
  w.refuse = false;
  let down = true;
  const app = await openPhone("./App.tsx", w, {
    clock: { time: NOW },
    storage: paired().storage,
    network: Object.fromEntries(
      Object.entries(routes(w)).map(([key, answer]) => [key, (request: Parameters<typeof answer>[0]) => (down ? { error: "offline" } : answer(request))]),
    ),
  });
  await app.waitFor("id:reconnecting");
  expect(app.shows("id:pair")).toBe(false);
  down = false;
  if (app.clock === null) throw new Error("the test needs a clock");
  await app.clock.runFor(2_000);
  await app.waitFor("text:Telegram: send a long report as one message");
  expect(app.shows("id:reconnecting")).toBe(false);
});

test("a read that ends after the server changed is dropped", async () => {
  const w = withWaiting();
  const { storage, keychain } = paired();
  let reads = 0;
  // The second read of the inbox (the one the first change asks for) ends 20 seconds late, with a row that is no longer true.
  w.inbox = () => {
    reads += 1;
    if (reads !== 2) return { body: waitingItems() };
    return { body: { items: [{ kind: "task", task: task("stale", { title: "Stale row", updatedAt: NOW }) }] }, delay: 20_000 };
  };
  w.streams.push({
    body: "",
    parts: [
      { body: event(1, { type: "task", task: "t2", owner: { type: "project", id: "p1" } }), delay: 1_000 },
      { body: event(2, { type: "task", task: "t2", owner: { type: "project", id: "p1" } }), delay: 4_000 },
    ],
  });
  const app = await openApp(w, { storage, keychain });
  await app.waitFor("text:Telegram: send a long report as one message");
  if (app.clock === null) throw new Error("the test needs a clock");
  await app.clock.runFor(1_000);
  await app.waitUntil(() => reads >= 2);
  // The server refuses the token meanwhile: the app returns to Pair and forgets the inbox.
  w.refuse = true;
  await app.clock.runFor(4_000);
  await app.waitFor("id:pair");
  w.refuse = false;
  w.inbox = () => ({ body: { items: [{ kind: "task", task: task("t7", { title: "The new connection's row", reason: "Waiting for acceptance", updatedAt: NOW }) }] } });
  await app.type("id:address", SERVER);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
  await app.waitFor("text:The new connection's row");
  // The first connection's read ends now; its answer is shown nowhere.
  await app.clock.runFor(20_000);
  expect(app.shows("text:Stale row")).toBe(false);
  expect(app.texts()).toContain("The new connection's row");
});

test("the names of the groups of a server are not the names of the next one while its own are on their way", async () => {
  const w = withWaiting();
  const other = makeStandIn();
  other.projects = [{ id: "p1", name: "Elsewhere", chat: "chat-p1" }];
  other.projectsDelay = 6_000;
  other.inbox = () => ({ body: { items: [{ kind: "task", task: task("t7", { title: "The other server's row", reason: "Waiting for acceptance", updatedAt: NOW }) }] }, delay: 5_000 });
  const { storage, keychain } = paired();
  w.streams.push({ body: "", parts: [{ body: event(1, { type: "task", task: "t2", owner: { type: "project", id: "p1" } }), delay: 1_000 }] });
  const app = await openPhone("./App.tsx", w, {
    keychain,
    clock: { time: NOW },
    storage,
    network: { ...routes(w), ...routes(other, OTHER_SERVER) },
  });
  await app.waitFor("text:Telegram: send a long report as one message");
  expect(startsWith(app, "operad")).toBe(true);
  w.refuse = true;
  if (app.clock === null) throw new Error("the test needs a clock");
  await app.clock.runFor(1_000);
  await app.waitFor("id:pair");
  await app.type("id:address", OTHER_SERVER);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
  await app.waitFor("id:inbox");
  // What the first server held is gone at once, before the other server has answered.
  expect(app.shows("text:Telegram: send a long report as one message")).toBe(false);
  await app.clock.runFor(5_000);
  await app.waitFor("text:The other server's row");
  // The other server's names are 6 seconds away: the first server's are not shown meanwhile.
  expect(startsWith(app, "operad")).toBe(false);
  expect(startsWith(app, "p1")).toBe(true);
  await app.clock.runFor(5_000);
  await app.waitUntil(() => startsWith(app, "Elsewhere"));
});

test("the Inbox in Chinese follows the phone's language", async () => {
  const w = makeStandIn();
  const app = await openApp(w, { ...paired(), languages: ["zh-Hans-CN"] });
  await app.waitFor("id:inbox-empty");
  expect(app.texts()).toContain("收件箱");
  expect(app.texts()).toContain("没有等你处理的事");
  expect(app.texts()).not.toContain("这里没有内容");
});

test("the empty Inbox says its line with no working task too", async () => {
  const w = makeStandIn();
  const app = await openApp(w, paired());
  await app.waitFor("id:inbox-empty");
  expect(app.texts()).toContain("Nothing waits for you");
  expect(app.texts()).not.toContain("Nothing here");
});

test("Pair in Chinese", async () => {
  const app = await openApp(makeStandIn(), { languages: ["zh-Hans-CN"] });
  await app.waitFor("id:pair");
  expect(app.texts()).toContain("配对");
});

for (const [id, ground] of [
  ["light", "#f9f9fb"],
  ["dark", "#1c1c21"],
  ["paper", "#fbf8f2"],
  ["paper-dark", "#231e19"],
] as const) {
  test(`the Inbox in the ${id} theme is drawn on that theme's sheet`, async () => {
    const w = withWaiting();
    const app = await openApp(w, paired({ theme: id }));
    await app.waitFor("text:Telegram: send a long report as one message");
    const style = app.viewStyle("id:inbox");
    expect(JSON.stringify(style).toLowerCase()).toContain(ground);
  });
}

test("a 401 while a task page is open goes back to Pair, and the next pairing opens on the Inbox", async () => {
  const w = withWaiting();
  const { storage, keychain } = paired();
  w.streams.push({ body: "", parts: [{ body: event(1, { type: "task", task: "t2", owner: { type: "project", id: "p1" } }), delay: 5_000 }] });
  const app = await openApp(w, { storage, keychain });
  await app.waitFor("text:Telegram: send a long report as one message");
  await app.press("id:row:task:t2");
  await app.waitFor("id:task-page");
  w.refuse = true;
  if (app.clock === null) throw new Error("the test needs a clock");
  await app.clock.runFor(5_000);
  await app.waitFor("id:pair");
  expect(app.shows("id:task-page")).toBe(false);
  w.refuse = false;
  await app.type("id:address", SERVER);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
  await app.waitFor("id:inbox-list");
  expect(app.shows("id:task-page")).toBe(false);
  expect(app.texts()).toContain("Inbox");
});

for (const [id, ground] of [
  ["light", "#f9f9fb"],
  ["dark", "#1c1c21"],
  ["paper", "#fbf8f2"],
  ["paper-dark", "#231e19"],
] as const) {
  test(`Pair and an opened page in the ${id} theme are drawn on that theme's sheet`, async () => {
    const pairing = await openApp(makeStandIn(), { storage: { theme: id } });
    await pairing.waitFor("id:pair");
    expect(JSON.stringify(pairing.viewStyle("id:pair")).toLowerCase()).toContain(ground);
    const w = withWaiting();
    const app = await openApp(w, paired({ theme: id }));
    await app.waitFor("text:Telegram: send a long report as one message");
    await app.press("id:row:task:t2");
    await app.waitFor("id:task-page");
    expect(JSON.stringify(app.viewStyle("id:task-page")).toLowerCase()).toContain(ground);
  });
}
