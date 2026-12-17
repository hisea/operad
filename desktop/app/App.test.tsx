// `nsh test`: the app headless as a macOS app, with stand-ins for what is
// outside it: the files, the `operad` command, the keychain, the tray and the
// server (network routes). The app's clock is manual: waits move it.
import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";

const HOME = "/Users/p";
const SETTINGS = `${HOME}/Library/Application Support/operad-desktop/desktop.json`;
const SERVE = `${HOME}/.operad-next/serve.json`;
const LOCAL = "http://127.0.0.1:8766";
const REMOTE = "http://10.0.0.5:8766";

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
  readonly files: Map<string, string>;
  readonly items: Map<string, string>;
  readonly ran: string[][];
  readonly trays: string[];
  inbox: unknown[];
  /** Tokens each server takes. */
  readonly takes: Map<string, string>;
  /** What `POST /v1/tasks/<id>/done` answers, by the body sent. */
  done: (body: string) => StubResponse;
  readonly sentDone: string[];
  /** What the person answers when asked about this computer's server, and how often they were asked. */
  answer: "yes" | "no";
  asked: number;
  /** The Last-Event-ID of each chat stream opened. */
  readonly lastEventIds: string[];
}

function world(): World {
  return {
    files: new Map(),
    items: new Map(),
    ran: [],
    trays: [],
    inbox: [],
    takes: new Map([[LOCAL, "t-local"]]),
    done: () => ({ body: task("t1", "done") }),
    sentDone: [],
    answer: "yes",
    asked: 0,
    lastEventIds: [],
  };
}

function authorised(w: World, origin: string, request: StubRequest): boolean {
  return request.headers["authorization"] === `Bearer ${w.takes.get(origin) ?? "none"}`;
}

/** The routes of one server: every one asks for its token. */
function routes(w: World, origin: string): Record<string, (request: StubRequest) => StubResponse> {
  const guard = (answer: (request: StubRequest) => StubResponse) => (request: StubRequest): StubResponse =>
    authorised(w, origin, request) ? answer(request) : { status: 401, body: { message: "the token is not known" } };
  return {
    [`GET ${origin}/v1/projects`]: guard(() => ({ body: { projects: [{ id: "p1", name: "Alpha", chat: "chat-p1", queues: ["default"], defaultQueue: "default", doneBy: "accept" }] } })),
    [`GET ${origin}/v1/bots`]: guard(() => ({ body: { bots: [{ id: "b1", name: "Scout", agent: "claude", chat: "chat-b1" }] } })),
    [`GET ${origin}/v1/inbox`]: guard(() => ({ body: { items: w.inbox } })),
    [`GET ${origin}/v1/tasks*`]: guard(() => ({
      body: { tasks: [task("t1", "pending"), task("t2", "queued"), task("t3", "working", { step: "check" }), task("t4", "done")] },
    })),
    [`GET ${origin}/v1/chats/chat-p1`]: guard(() => ({
      body: {
        id: "chat-p1",
        kind: "project",
        owner: "p1",
        agent: "claude",
        messages: [{ id: "m1", from: "person", text: "Plan the release", attachments: [], time: 1 }],
        questions: [],
        answered: [],
        lastEventId: "5",
      },
    })),
    [`GET ${origin}/v1/chats/chat-p1/events`]: guard((request) => {
      w.lastEventIds.push(request.headers["last-event-id"] ?? "");
      const message = { id: "m2", from: "agent", text: "The **release** plan.", attachments: [], time: 2 };
      return { body: `id: 6\ndata: ${JSON.stringify({ type: "message", message })}\n\n`, open: true };
    }),
    [`POST ${origin}/v1/tasks/t1/done`]: guard((request) => {
      w.sentDone.push(request.body ?? "");
      return w.done(request.body ?? "");
    }),
  };
}

async function openApp(w: World) {
  const app = await open("./App.tsx", {
    platform: "macos",
    clock: {},
    network: { ...routes(w, LOCAL), ...routes(w, REMOTE) },
    modules: {
      os: { homedir: () => HOME },
      "fs/promises": {
        readFile: (path: string) => {
          const text = w.files.get(path);
          if (text === undefined) throw Object.assign(new Error("no such file"), { code: "ENOENT" });
          return text;
        },
        writeFile: (path: string, text: string) => void w.files.set(path, text),
        mkdir: () => undefined,
      },
      process: {
        // The machine's own OPERAD_HOME must not reach the app.
        env: {},
        run: (command: string, args: string[]) => {
          w.ran.push([command, ...args]);
          if (args[1] === "install") {
            w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
            return { code: 0, stdout: "installed", stderr: "" };
          }
          return { code: 0, stdout: "t-local\n", stderr: "" };
        },
      },
      "operad-desktop-native": {
        "Keychain.get": (server: string) => w.items.get(server) ?? null,
        "Keychain.set": (server: string, token: string) => void w.items.set(server, token),
        "Keychain.delete": (server: string) => void w.items.delete(server),
      },
      "nsh/base": {
        "AlertDialog.show": () => {
          w.asked += 1;
          return { action: w.answer };
        },
      },
      "nsh/desktop": {
        "Tray.set": (options: { title?: { text: string }[] }) => void w.trays.push((options.title ?? []).map((run) => run.text).join("")),
      },
    },
  });
  return app;
}

test("on first open with no server, asks once, registers the service and waits for it", async () => {
  const w = world();
  w.inbox = [{ kind: "task", task: task("t1", "pending") }, { kind: "task", task: task("t9", "pending") }];
  const app = await openApp(w);
  await app.waitFor("id:nav:inbox");
  expect(w.asked).toBe(1);
  expect(w.ran).toEqual([
    ["operad", "serve", "install"],
    ["operad", "serve", "token", "--client", "operad desktop"],
  ]);
  expect(w.ran.some((args) => args.length === 2 && args[1] === "serve")).toBe(false);
  expect(w.items.get(LOCAL)).toBe("t-local");
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ askedService: true });
  await app.waitUntil(() => w.trays.at(-1) === "2");
});

test("asks only once: declined, it shows pairing now and on the next open", async () => {
  const w = world();
  w.answer = "no";
  const first = await openApp(w);
  await first.waitFor("id:pair-link");
  expect(w.asked).toBe(1);
  expect(w.ran).toEqual([]);
  const second = await openApp(w);
  await second.waitFor("id:pair-link");
  expect(w.asked).toBe(1);
  expect(w.ran).toEqual([]);
});

test("pairs by a pasted link, keeping the token only after the server takes it", async () => {
  const w = world();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true }));
  w.takes.set(REMOTE, "good");
  const app = await openApp(w);
  await app.waitFor("id:pair-link");
  await app.type("id:link", `operad://pair?url=${encodeURIComponent(REMOTE)}&token=bad`);
  await app.press("id:pair-link");
  await app.waitFor("text:the token is not known");
  expect(w.items.size).toBe(0);
  await app.type("id:link", `operad://pair?url=${encodeURIComponent(REMOTE)}&token=good`);
  await app.press("id:pair-link");
  await app.waitFor("id:nav:inbox");
  expect(w.items.get(REMOTE)).toBe("good");
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ askedService: true, address: REMOTE });
});

test("pairs by address and token", async () => {
  const w = world();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true }));
  w.takes.set(REMOTE, "good");
  const app = await openApp(w);
  await app.waitFor("id:pair-address");
  await app.type("id:address", "10.0.0.5:8766");
  await app.type("id:token", "good");
  await app.press("id:pair-address");
  await app.waitFor("id:nav:inbox");
  expect(w.items.get(REMOTE)).toBe("good");
});

test("each task offers the actions its state allows", async () => {
  const w = world();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.items.set(LOCAL, "t-local");
  const app = await openApp(w);
  await app.waitFor("id:nav:tasks");
  await app.press("id:nav:tasks");
  await app.waitFor("text:task t1");
  expect(app.shows("id:done:t1")).toBe(true);
  expect(app.shows("id:runChecksAgain:t1")).toBe(true);
  expect(app.shows("id:close:t1")).toBe(true);
  expect(app.shows("id:moveToFront:t2")).toBe(true);
  expect(app.shows("id:done:t2")).toBe(false);
  expect(app.shows("id:close:t3")).toBe(true);
  expect(app.shows("id:done:t3")).toBe(false);
  expect(app.shows("text:Running checks")).toBe(true);
  expect(app.shows("id:close:t4")).toBe(false);
});

test("a Done refused for failed checks asks once more and confirms past them", async () => {
  const w = world();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.items.set(LOCAL, "t-local");
  const line = 'task "t1" has not passed its checks on the latest work; a person can confirm to merge it without them';
  w.done = (body) => (body.includes("pastFailedChecks") ? { body: task("t1", "done") } : { status: 409, body: { message: line } });
  const app = await openApp(w);
  await app.waitFor("id:nav:tasks");
  await app.press("id:nav:tasks");
  await app.waitFor("id:done:t1");
  await app.press("id:done:t1");
  await app.waitFor(`text:${line}`);
  await app.press("id:confirm:t1");
  await app.waitUntil(() => w.sentDone.length === 2);
  expect(w.sentDone.map((body) => JSON.parse(body) as unknown)).toEqual([{}, { pastFailedChecks: true }]);
});

test("a Done refused for another reason shows the line and no confirmation", async () => {
  const w = world();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.items.set(LOCAL, "t-local");
  w.done = () => ({ status: 409, body: { message: 'the opener is not authorised to accept task "t1" as done' } });
  const app = await openApp(w);
  await app.waitFor("id:nav:tasks");
  await app.press("id:nav:tasks");
  await app.waitFor("id:done:t1");
  await app.press("id:done:t1");
  await app.waitFor('text:the opener is not authorised to accept task "t1" as done');
  expect(app.shows("id:confirm:t1")).toBe(false);
});

test("the inbox's login link opens only when the server gave it and it is https", async () => {
  const w = world();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.items.set(LOCAL, "t-local");
  w.inbox = [{ kind: "login", prompt: "Log in to the tailnet", url: "https://login.tailscale.com/a/1" }];
  const app = await openApp(w);
  await app.waitFor("text:Log in to the tailnet");
  await app.press("text:Open the link");
  await app.waitUntil(() => app.openedUrls().length === 1);
  expect(app.openedUrls()).toEqual(["https://login.tailscale.com/a/1"]);

  const plain = world();
  plain.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  plain.items.set(LOCAL, "t-local");
  plain.inbox = [{ kind: "login", prompt: "Log in to the tailnet", url: "http://login.example/a/1" }];
  const other = await openApp(plain);
  await other.waitFor("text:Log in to the tailnet");
  expect(other.shows("text:Open the link")).toBe(false);
});

test("the tray shows how many things wait, read again every 30 seconds", async () => {
  const w = world();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.items.set(LOCAL, "t-local");
  w.inbox = [{ kind: "task", task: task("t1", "pending") }];
  const app = await openApp(w);
  await app.waitUntil(() => w.trays.at(-1) === "1");
  w.inbox = [...w.inbox, { kind: "task", task: task("t9", "pending") }, { kind: "task", task: task("t8", "pending") }];
  await app.wait(30_000);
  await app.waitUntil(() => w.trays.at(-1) === "3");
});

test("a page's link to a chat opens the chat page, read and then live", async () => {
  const w = world();
  w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
  w.items.set(LOCAL, "t-local");
  const app = await openApp(w);
  await app.waitFor("id:nav:projects");
  await app.press("id:nav:projects");
  await app.waitFor("text:Alpha");
  await app.press("id:chat:p1");
  await app.waitFor("text:Plan the release");
  await app.waitFor("id:message:m2");
  expect(w.lastEventIds).toEqual(["5"]);
  expect(app.shows("text:Project · p1")).toBe(true);
});
