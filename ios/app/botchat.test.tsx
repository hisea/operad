// Headless tests of a bot's chat on the phone (`nsh test botchat.test.tsx`): Stop, the files and pictures the system's
// pickers give (progress, removal, too large), a failed send that keeps the text and the files, also over the app's
// stay in the background, and the messages that wait (edit, withdraw, send now). The server is a stand-in
// (./stand-in.ts) and the keychain a map; no word here is new: the words are the desktop's.
import { expect, open, test, type App, type PickFile } from "nsh/test";
import { operadClient } from "../../desktop/src/api/operad-api";
import { addFiles, heldOf, removeFile } from "./files";
import { event, makeStandIn, routes, SERVER, TOKEN, type StandIn } from "./stand-in";

const SERVICE = "io.operad.ios.next";
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const MINUTE = 60_000;
const CHAT = "chat-b1";

interface Options {
  readonly languages?: string[];
}

function openApp(w: StandIn, options: Options = {}): Promise<App> {
  const keychain = new Map<string, string>([[SERVER, TOKEN]]);
  return open("./tab-check.tsx", {
    platform: "ios",
    clock: { time: NOW },
    storage: { settings: JSON.stringify({ address: SERVER }) },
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

const person = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, from: "person", text, attachments: [], time: NOW - 10 * MINUTE, ...extra });
const agent = (id: string, text: string) => ({ id, from: "agent", text, attachments: [], time: NOW - 5 * MINUTE });

/** A bot's chat whose last message is the person's: a reply runs. `waiting` is there, so the server tells of waiting messages. */
function botWorld(extra: Record<string, unknown> = {}, messages: readonly unknown[] = [person("m1", "Anything tomorrow morning?")]): StandIn {
  const w = makeStandIn();
  w.chats[CHAT] = { id: CHAT, kind: "bot", owner: "b1", agent: "claude", messages, questions: [], answered: [], lastEventId: "5", waiting: [], ...extra };
  return w;
}

async function openBot(w: StandIn, options: Options = {}): Promise<App> {
  const app = await openApp(w, options);
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  await app.waitFor("id:owner:bot:b1");
  await app.press("id:owner:bot:b1");
  await app.waitFor("id:draft");
  return app;
}

const clockOf = (app: App) => {
  if (app.clock === null) throw new Error("the app has no manual clock");
  return app.clock;
};

const callsTo = (w: StandIn, method: string, path: string) => w.calls.filter((call) => call.method === method && call.path === path);

const kept = (id: string, name: string, size: number, picture = false) => ({ id, name, type: picture ? "image/png" : "text/plain", size, picture });

// One pixel, as a picture the picker gives.
const PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 255, 255, 63, 0, 5, 254, 2, 254, 167, 53, 129, 132, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);
const textFile = (name: string, size = 4): PickFile => ({ name, type: "text/plain", data: new Uint8Array(size) });

test("while a reply runs and nothing is written the send button is Stop: one press asks the server once, and the reply is over", async () => {
  const w = botWorld();
  w.answers[`/v1/chats/${CHAT}/stop`] = () => ({ delay: 1_000, body: { chat: CHAT, stopped: true } });
  const app = await openBot(w);
  expect(app.shows("id:stop")).toBe(true);
  expect(app.shows("id:send")).toBe(false);
  expect(app.accessibility("id:stop")?.label).toBe("Stop");
  await app.press("id:stop");
  await app.press("id:stop");
  await clockOf(app).runFor(1_000);
  await app.waitFor("id:send");
  expect(app.shows("id:stop")).toBe(false);
  expect(callsTo(w, "POST", `/v1/chats/${CHAT}/stop`)).toHaveLength(1);
});

test("text in the field makes the button Send again while a reply runs; a refused Stop says why and stays Stop", async () => {
  const w = botWorld();
  w.answers[`/v1/chats/${CHAT}/stop`] = () => ({ status: 409, body: { message: "the reply has ended" } });
  const app = await openBot(w);
  await app.press("id:stop");
  await app.waitFor("text:the reply has ended");
  expect(app.shows("id:stop")).toBe(true);
  await app.type("id:draft", "and");
  await app.waitFor("id:send");
  expect(app.shows("id:stop")).toBe(false);
  await app.clear("id:draft");
  await app.waitFor("id:stop");
});

test("no reply runs when the last message is the agent's: the field has Send and no Stop", async () => {
  const w = botWorld({}, [person("m1", "Anything tomorrow morning?"), agent("m2", "A review at ten.")]);
  const app = await openBot(w);
  expect(app.shows("id:send")).toBe(true);
  expect(app.shows("id:stop")).toBe(false);
});

test("Add a file opens the system's file picker for up to ten files, 25 MB each; a file shows as a chip that says it uploads, then its size, and is sent with the message", async () => {
  const w = botWorld({}, [agent("m1", "A review at ten.")]);
  w.answers[`/v1/chats/${CHAT}/uploads`] = () => ({ delay: 2_000, body: kept("u1", "notes.txt", 4) });
  w.answers[`/v1/chats/${CHAT}/messages`] = () => ({ body: { chat: CHAT, delivered: true, message: person("m2", "see the notes", { attachments: [{ name: "notes.txt", type: "text/plain", size: 4, picture: false }] }) } });
  const app = await openBot(w);
  app.onPick(() => [textFile("notes.txt")]);
  await app.press("id:add-file");
  await app.waitFor("id:chips");
  expect(app.picks()).toMatchObject([{ kind: "files", multiple: true, limit: 10, maxSize: 25 * 1024 * 1024 }]);
  const chip = app.texts();
  expect(chip).toContain("notes.txt");
  expect(chip).toContain("uploading…");
  expect(callsTo(w, "POST", `/v1/chats/${CHAT}/uploads`)[0]?.search).toBe("?name=notes.txt");
  // While it uploads the message cannot be sent.
  await app.type("id:draft", "see the notes");
  expect(app.accessibility("id:send")?.disabled).toBe(true);
  await clockOf(app).runFor(2_000);
  await app.waitUntil(() => app.texts().includes("4 B"));
  expect(app.texts()).not.toContain("uploading…");
  expect(app.accessibility("id:send")?.disabled).toBe(false);
  await app.press("id:send");
  await app.waitFor("id:message:m2");
  const body = JSON.parse(callsTo(w, "POST", `/v1/chats/${CHAT}/messages`).length === 1 ? (w.posts.find((post) => post.path === `/v1/chats/${CHAT}/messages`)?.body ?? "{}") : "{}");
  expect(body).toEqual({ text: "see the notes", uploads: ["u1"] });
  // What was sent leaves the field.
  expect(app.shows("id:chips")).toBe(false);
  expect(app.value("id:draft") ?? "").toBe("");
});

test("Add a picture opens the system's photo picker; the picture shows small in its chip, and a message of pictures only can be sent", async () => {
  const w = botWorld({}, [agent("m1", "A review at ten.")]);
  w.answers[`/v1/chats/${CHAT}/uploads`] = () => ({ body: kept("u1", "photo.png", PNG.length, true) });
  w.answers[`/v1/chats/${CHAT}/messages`] = () => ({ body: { chat: CHAT, delivered: true, message: person("m2", "", { attachments: [{ name: "photo.png", type: "image/png", size: PNG.length, picture: true }] }) } });
  const app = await openBot(w);
  app.onPick(() => [{ name: "photo.png", type: "image/png", data: PNG }]);
  await app.press("id:add-picture");
  await app.waitFor("id:chips");
  expect(app.picks()).toMatchObject([{ kind: "images", multiple: true, limit: 10 }]);
  await app.waitUntil(() => app.shows("id:preview:file-1"));
  await app.waitUntil(() => app.texts().includes(`${PNG.length} B`));
  await app.press("id:send");
  await app.waitFor("id:message:m2");
  expect(JSON.parse(w.posts.find((post) => post.path === `/v1/chats/${CHAT}/messages`)?.body ?? "{}")).toEqual({ uploads: ["u1"] });
});

test("a chip is taken back with Remove: an upload on its way stops and what the server kept is deleted", async () => {
  const w = botWorld({}, [agent("m1", "A review at ten.")]);
  w.answers[`/v1/chats/${CHAT}/uploads`] = () => ({ body: kept("u1", "notes.txt", 4) });
  w.answers[`/v1/chats/${CHAT}/uploads/u1`] = () => ({ body: kept("u1", "notes.txt", 4) });
  const app = await openBot(w);
  app.onPick(() => [textFile("notes.txt")]);
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("4 B"));
  expect(app.accessibility("id:remove:file-1")?.label).toBe("Remove, notes.txt");
  await app.press("id:remove:file-1");
  await app.waitFor("id:chips", { state: "gone" });
  await app.waitUntil(() => callsTo(w, "DELETE", `/v1/chats/${CHAT}/uploads/u1`).length === 1);
  // Nothing is sent with nothing in the field.
  expect(app.accessibility("id:send")?.disabled).toBe(false);
  await app.press("id:send");
  expect(callsTo(w, "POST", `/v1/chats/${CHAT}/messages`)).toHaveLength(0);
});

test("Remove while a file is still uploading takes the chip away, and the upload brings nothing back", async () => {
  const w = botWorld({}, [agent("m1", "A review at ten.")]);
  w.answers[`/v1/chats/${CHAT}/uploads`] = () => ({ delay: 2_000, body: kept("u1", "notes.txt", 4) });
  w.answers[`/v1/chats/${CHAT}/uploads/u1`] = () => ({ body: kept("u1", "notes.txt", 4) });
  const app = await openBot(w);
  app.onPick(() => [textFile("notes.txt")]);
  await app.press("id:add-file");
  await app.waitFor("text:uploading…");
  await app.press("id:remove:file-1");
  await app.waitFor("id:chips", { state: "gone" });
  // The answer comes after the chip went: it stays gone, and the next message carries no file.
  await clockOf(app).runFor(2_000);
  expect(app.shows("id:chips")).toBe(false);
  await app.type("id:draft", "without");
  await app.press("id:send");
  await app.waitUntil(() => w.posts.some((post) => post.path === `/v1/chats/${CHAT}/messages`));
  expect(JSON.parse(w.posts.find((post) => post.path === `/v1/chats/${CHAT}/messages`)?.body ?? "{}")).toEqual({ text: "without" });
});

// The stand-in of the page's tests drops the answer of a request that was stopped. Here the answer arrives all the same, as
// when the server had kept the file before the stop reached it.
test("the server's answer to an upload that was taken back deletes what it kept", async () => {
  let answer: () => void = () => undefined;
  let deleted: (path: string) => void = () => undefined;
  const removal = new Promise<string>((resolve) => {
    deleted = resolve;
  });
  const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const client = operadClient({
    baseUrl: SERVER,
    token: TOKEN,
    fetch: (url, init) => {
      if (init.method === "DELETE") {
        deleted(new URL(url).pathname);
        return Promise.resolve(json(kept("u1", "notes.txt", 4)));
      }
      return new Promise<Response>((resolve) => {
        answer = () => resolve(json(kept("u1", "notes.txt", 4)));
      });
    },
  });
  const chat = "chat-late";
  addFiles(client, chat, [{ name: "notes.txt", size: 4, type: "text/plain", blob: new Blob([new Uint8Array(4)]) }]);
  const [chip] = heldOf(chat).chips();
  if (chip === undefined) throw new Error("no chip");
  removeFile(client, chat, chip.key);
  answer();
  expect(await removal).toBe(`/v1/chats/${chat}/uploads/u1`);
  expect(heldOf(chat).chips()).toEqual([]);
});

test("a file over 25 MB is not uploaded and says why; a refusal of the server is said in its words; the message goes without them", async () => {
  const w = botWorld({}, [agent("m1", "A review at ten.")]);
  w.answers[`/v1/chats/${CHAT}/uploads`] = () => ({ status: 415, body: { message: "this kind of file is not taken" } });
  w.answers[`/v1/chats/${CHAT}/messages`] = () => ({ body: { chat: CHAT, delivered: true, message: person("m2", "without") } });
  const app = await openBot(w);
  app.onPick(() => [textFile("huge.zip", 26 * 1024 * 1024), textFile("odd.bin")]);
  await app.press("id:add-file");
  await app.waitFor("text:this kind of file is not taken");
  expect(app.texts()).toContain("Too large, 25 MB at most");
  expect(callsTo(w, "POST", `/v1/chats/${CHAT}/uploads`)).toHaveLength(1);
  await app.type("id:draft", "without");
  await app.press("id:send");
  await app.waitFor("id:message:m2");
  expect(JSON.parse(w.posts.find((post) => post.path === `/v1/chats/${CHAT}/messages`)?.body ?? "{}")).toEqual({ text: "without" });
  // The files that failed stay, with their lines, until they are removed.
  expect(app.shows("id:chip:file-1")).toBe(true);
  await app.press("id:remove:file-1");
  await app.press("id:remove:file-2");
  await app.waitFor("id:chips", { state: "gone" });
});

test("a picture over 25 MB is not uploaded either: the photo picker has no size to hold it to, the page does", async () => {
  const w = botWorld({}, [agent("m1", "A review at ten.")]);
  const app = await openBot(w);
  app.onPick(() => [{ name: "huge.png", type: "image/png", data: new Uint8Array(26 * 1024 * 1024) }]);
  await app.press("id:add-picture");
  await app.waitFor("text:Too large, 25 MB at most");
  expect(callsTo(w, "POST", `/v1/chats/${CHAT}/uploads`)).toHaveLength(0);
});

test("a server that refuses a file for its size says Too large; any other 413 is said in the server's words", async () => {
  const w = botWorld({}, [agent("m1", "A review at ten.")]);
  w.answers[`/v1/chats/${CHAT}/uploads`] = () => ({ status: 413, body: { message: "a file may be at most 25 MB" } });
  const app = await openBot(w);
  app.onPick(() => [textFile("a.txt")]);
  await app.press("id:add-file");
  await app.waitFor("text:Too large, 25 MB at most");
  w.answers[`/v1/chats/${CHAT}/uploads`] = () => ({ status: 413, body: { message: "a message takes at most 10 files" } });
  await app.press("id:add-file");
  await app.waitFor("text:a message takes at most 10 files");
  expect(app.texts().filter((line) => line === "Too large, 25 MB at most")).toHaveLength(1);
});

test("a send that is refused keeps the text and the files, and sends them as they were once it can", async () => {
  const w = botWorld({}, [agent("m1", "A review at ten.")]);
  w.answers[`/v1/chats/${CHAT}/uploads`] = () => ({ body: kept("u1", "notes.txt", 4) });
  let refuse = true;
  w.answers[`/v1/chats/${CHAT}/messages`] = () => (refuse ? { status: 503, body: { message: "the server is busy" } } : { body: { chat: CHAT, delivered: true, message: person("m2", "see the notes") } });
  const app = await openBot(w);
  app.onPick(() => [textFile("notes.txt")]);
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("4 B"));
  await app.type("id:draft", "see the notes");
  await app.press("id:send");
  await app.waitFor("text:the server is busy");
  expect(app.value("id:draft")).toBe("see the notes");
  expect(app.shows("id:chip:file-1")).toBe(true);
  refuse = false;
  await app.press("id:send");
  await app.waitFor("id:message:m2");
  const sends = w.posts.filter((post) => post.path === `/v1/chats/${CHAT}/messages`).map((post) => JSON.parse(post.body));
  expect(sends).toEqual([
    { text: "see the notes", uploads: ["u1"] },
    { text: "see the notes", uploads: ["u1"] },
  ]);
});

test("the app goes to the background while a message is sent and the connection breaks: the text and the files are there when it returns, and the send can be made again", async () => {
  const w = botWorld({}, [agent("m1", "A review at ten.")]);
  w.answers[`/v1/chats/${CHAT}/uploads`] = () => ({ body: kept("u1", "notes.txt", 4) });
  let broken = true;
  w.answers[`/v1/chats/${CHAT}/messages`] = () =>
    broken ? { delay: 3_000, error: "the connection was lost" } : { body: { chat: CHAT, delivered: true, message: person("m2", "see the notes") } };
  const app = await openBot(w);
  app.onPick(() => [textFile("notes.txt")]);
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("4 B"));
  await app.type("id:draft", "see the notes");
  await app.press("id:send");
  await app.setLifecycle("background");
  await clockOf(app).runFor(3_000);
  await app.setLifecycle("active");
  await app.waitFor("id:send-refusal");
  expect(app.value("id:draft")).toBe("see the notes");
  expect(app.shows("id:chip:file-1")).toBe(true);
  expect(app.texts()).toContain("4 B");
  broken = false;
  await app.press("id:send");
  await app.waitFor("id:message:m2");
  expect(w.posts.filter((post) => post.path === `/v1/chats/${CHAT}/messages`).map((post) => JSON.parse(post.body))).toEqual([
    { text: "see the notes", uploads: ["u1"] },
    { text: "see the notes", uploads: ["u1"] },
  ]);
});

test("a file that is on its way when the app goes to the background and fails there shows its line, and the text stays", async () => {
  const w = botWorld({}, [agent("m1", "A review at ten.")]);
  w.answers[`/v1/chats/${CHAT}/uploads`] = () => ({ delay: 2_000, error: "the connection was lost" });
  const app = await openBot(w);
  await app.type("id:draft", "see the notes");
  app.onPick(() => [textFile("notes.txt")]);
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("uploading…"));
  await app.setLifecycle("background");
  await clockOf(app).runFor(2_000);
  await app.setLifecycle("active");
  await app.waitUntil(() => !app.texts().includes("uploading…"));
  expect(app.shows("id:chip:file-1")).toBe(true);
  expect(app.value("id:draft")).toBe("see the notes");
  expect(app.accessibility("id:send")?.disabled).toBe(false);
});

test("what is written and the files picked stay when the page is left and opened again", async () => {
  const w = botWorld({}, [agent("m1", "A review at ten.")]);
  w.answers[`/v1/chats/${CHAT}/uploads`] = () => ({ body: kept("u1", "notes.txt", 4) });
  const app = await openBot(w);
  app.onPick(() => [textFile("notes.txt")]);
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("4 B"));
  await app.type("id:draft", "later");
  await app.press("id:back");
  await app.waitFor("id:owner:bot:b1");
  await app.press("id:owner:bot:b1");
  await app.waitFor("id:draft");
  expect(app.value("id:draft")).toBe("later");
  expect(app.shows("id:chip:file-1")).toBe(true);
});

test("the field is emptied on sending: a refused message comes back in front of what was added, a taken one leaves it, also when the page is left", async () => {
  const w = botWorld({}, [agent("m1", "A review at ten.")]);
  let uploaded = 0;
  w.answers[`/v1/chats/${CHAT}/uploads`] = () => {
    uploaded += 1;
    return { body: kept(`u${uploaded}`, `${uploaded}.txt`, 4) };
  };
  let refuse = true;
  w.answers[`/v1/chats/${CHAT}/messages`] = () => (refuse ? { delay: 1_000, status: 503, body: { message: "the server is busy" } } : { delay: 1_000, body: { chat: CHAT, delivered: true } });
  const app = await openBot(w);
  app.onPick(() => [textFile("notes.txt")]);
  await app.press("id:add-file");
  await app.waitFor("text:4 B");
  await app.type("id:draft", "with a file");
  await app.press("id:send");
  expect(app.value("id:draft")).toBe("");
  expect(app.shows("id:chip:file-1")).toBe(false);
  await app.press("id:add-file");
  await app.waitFor("id:chip:file-2");
  await app.type("id:draft", "more");
  await clockOf(app).runFor(1_000);
  await app.waitFor("id:send-refusal");
  expect(app.value("id:draft")).toBe("with a file\n\nmore");
  expect(app.shows("id:chip:file-1")).toBe(true);
  expect(app.shows("id:chip:file-2")).toBe(true);
  for (const taken of [false, true]) {
    refuse = !taken;
    await app.press("id:send");
    await app.press("id:back");
    await app.waitFor("id:owner:bot:b1");
    await clockOf(app).runFor(1_000);
    await app.press("id:owner:bot:b1");
    await app.waitFor("id:draft");
    expect(app.value("id:draft")).toBe(taken ? "" : "with a file\n\nmore");
    expect(app.shows("id:chip:file-1")).toBe(!taken);
  }
});

const waitingOf = (id: string, text: string, extra: Record<string, unknown> = {}) => person(id, text, { time: NOW - MINUTE, ...extra });

function waitingWorld(): StandIn {
  return botWorld({ waiting: [waitingOf("w1", "Also show the picture at half size on a narrow window."), waitingOf("w2", "And keep the alt text.")] });
}

test("the messages that wait show above the field in their order with the line that counts them; the stream is asked for their events", async () => {
  const w = waitingWorld();
  w.chatStreams[CHAT] = {
    body: "",
    parts: [
      { delay: 1_000, body: event(6, { type: "waiting", message: waitingOf("w3", "A third one.") }) },
      { delay: 1_000, body: event(7, { type: "waiting-end", message: "w1", reason: "withdrawn" }) },
    ],
  };
  const app = await openBot(w);
  await app.waitFor("id:waiting");
  expect(w.chatQueries).toEqual(["?include=waiting"]);
  expect(app.texts()).toContain("2 queued");
  expect(app.texts()).toContain("Sent when this reply ends");
  expect(app.texts().filter((line) => line.startsWith("Also show") || line.startsWith("And keep"))).toEqual(["Also show the picture at half size on a narrow window.", "And keep the alt text."]);
  await clockOf(app).runFor(1_000);
  await app.waitFor("id:waiting:w3");
  expect(app.texts()).toContain("3 queued");
  await clockOf(app).runFor(1_000);
  await app.waitFor("id:waiting:w1", { state: "gone" });
  expect(app.texts()).toContain("2 queued");
});

test("a message sent while a reply runs waits: the answer's message shows above the field and the field is empty", async () => {
  const w = botWorld();
  w.answers[`/v1/chats/${CHAT}/messages`] = () => ({ body: { chat: CHAT, delivered: false, waiting: waitingOf("w9", "Then the other file too.") } });
  const app = await openBot(w);
  await app.type("id:draft", "Then the other file too.");
  await app.press("id:send");
  await app.waitFor("id:waiting:w9");
  expect(app.value("id:draft") ?? "").toBe("");
  expect(app.texts()).toContain("1 queued");
  expect(app.shows("id:message:w9")).toBe(false);
});

test("Withdraw takes a waiting message back; a refusal says why and leaves the line", async () => {
  const w = waitingWorld();
  w.answers[`/v1/chats/${CHAT}/waiting/w1`] = () => ({ body: waitingOf("w1", "Also show the picture at half size on a narrow window.") });
  w.answers[`/v1/chats/${CHAT}/waiting/w2`] = () => ({ status: 409, body: { message: "the message was sent" } });
  const app = await openBot(w);
  await app.waitFor("id:withdraw:w1");
  expect(app.accessibility("id:withdraw:w1")?.label).toBe("Withdraw, Also show the picture at half size on a narrow window.");
  await app.press("id:withdraw:w1");
  await app.waitFor("id:waiting:w1", { state: "gone" });
  expect(callsTo(w, "DELETE", `/v1/chats/${CHAT}/waiting/w1`)).toHaveLength(1);
  await app.press("id:withdraw:w2");
  await app.waitFor("text:the message was sent");
  expect(app.shows("id:waiting:w2")).toBe(true);
});

test("Send sends a waiting message now: it joins the chat; where the agent cannot take it, it stays", async () => {
  const w = waitingWorld();
  w.answers[`/v1/chats/${CHAT}/waiting/w1/send`] = () => ({ body: { chat: CHAT, sent: true, message: waitingOf("w1", "Also show the picture at half size on a narrow window.") } });
  w.answers[`/v1/chats/${CHAT}/waiting/w2/send`] = () => ({ body: { chat: CHAT, sent: false, message: waitingOf("w2", "And keep the alt text.") } });
  const app = await openBot(w);
  await app.waitFor("id:send-now:w1");
  await app.press("id:send-now:w1");
  await app.waitFor("id:message:w1");
  expect(app.shows("id:waiting:w1")).toBe(false);
  await app.press("id:send-now:w2");
  await app.waitUntil(() => callsTo(w, "POST", `/v1/chats/${CHAT}/waiting/w2/send`).length === 1);
  expect(app.shows("id:waiting:w2")).toBe(true);
  expect(app.shows("id:message:w2")).toBe(false);
});

test("a waiting message refused for an agent this computer does not have says so in the app's words, and stays", async () => {
  const w = waitingWorld();
  w.answers[`/v1/chats/${CHAT}/waiting/w1/send`] = () => ({ status: 409, body: { message: 'this server does not run an agent named "codex"', field: "agent" } });
  const app = await openBot(w);
  await app.waitFor("id:send-now:w1");
  await app.press("id:send-now:w1");
  await app.waitFor("text:codex is not installed on this computer.");
  expect(app.shows("id:waiting:w1")).toBe(true);
});

test("Edit turns the line into a field: Save sends the new text, Cancel leaves it as it was, a refusal keeps the field, nothing empty is saved", async () => {
  const w = waitingWorld();
  w.answers[`/v1/chats/${CHAT}/waiting/w2`] = (body) => {
    const text = (JSON.parse(body) as { text: string }).text;
    return text === "refused" ? { status: 409, body: { message: "the message was sent" } } : { body: waitingOf("w2", text) };
  };
  const app = await openBot(w);
  await app.press("id:edit:w2");
  await app.waitFor("id:waiting-edit:w2");
  expect(app.value("id:waiting-edit:w2")).toBe("And keep the alt text.");
  await app.press("id:cancel:w2");
  await app.waitFor("id:waiting-edit:w2", { state: "gone" });
  expect(callsTo(w, "PATCH", `/v1/chats/${CHAT}/waiting/w2`)).toHaveLength(0);
  expect(app.texts()).toContain("And keep the alt text.");
  // Nothing empty is saved.
  await app.press("id:edit:w2");
  await app.waitFor("id:waiting-edit:w2");
  await app.clear("id:waiting-edit:w2");
  await app.waitUntil(() => app.accessibility("id:save:w2")?.disabled === true);
  await app.submit("id:waiting-edit:w2");
  expect(callsTo(w, "PATCH", `/v1/chats/${CHAT}/waiting/w2`)).toHaveLength(0);
  // A refusal keeps the field and its text.
  await app.type("id:waiting-edit:w2", "refused");
  await app.press("id:save:w2");
  await app.waitFor("text:the message was sent");
  expect(app.shows("id:waiting-edit:w2")).toBe(true);
  // Save saves.
  await app.clear("id:waiting-edit:w2");
  await app.type("id:waiting-edit:w2", "And the caption.");
  await app.press("id:save:w2");
  await app.waitFor("id:waiting-edit:w2", { state: "gone" });
  expect(app.texts()).toContain("And the caption.");
  expect(w.posts.filter((post) => post.path === `/v1/chats/${CHAT}/waiting/w2`).map((post) => JSON.parse(post.body)).at(-1)).toEqual({ text: "And the caption." });
});

test("Chinese typed into the field of a waiting message is saved once it is committed, never while an input method composes", async () => {
  const w = waitingWorld();
  w.answers[`/v1/chats/${CHAT}/waiting/w2`] = (body) => ({ body: waitingOf("w2", (JSON.parse(body) as { text: string }).text) });
  const app = await openBot(w);
  await app.press("id:edit:w2");
  await app.waitFor("id:waiting-edit:w2");
  await app.type("id:waiting-edit:w2", " 你");
  await app.compose("id:waiting-edit:w2", "hao");
  await app.press("id:save:w2");
  expect(callsTo(w, "PATCH", `/v1/chats/${CHAT}/waiting/w2`)).toHaveLength(0);
  expect(app.shows("id:waiting-edit:w2")).toBe(true);
  // Return does nothing either while the input method composes.
  await app.keyboard.press("Enter");
  expect(callsTo(w, "PATCH", `/v1/chats/${CHAT}/waiting/w2`)).toHaveLength(0);
  expect(app.shows("id:waiting-edit:w2")).toBe(true);
  await app.compose("id:waiting-edit:w2", "");
  await app.clear("id:waiting-edit:w2");
  await app.type("id:waiting-edit:w2", "你好");
  await app.press("id:save:w2");
  await app.waitFor("id:waiting-edit:w2", { state: "gone" });
  expect(w.posts.filter((post) => post.path === `/v1/chats/${CHAT}/waiting/w2`).map((post) => JSON.parse(post.body))).toEqual([{ text: "你好" }]);
});

test("a server that tells nothing of waiting messages: no strip, and the stream is asked for nothing more", async () => {
  const w = botWorld();
  const chat = w.chats[CHAT] as Record<string, unknown>;
  delete chat["waiting"];
  const app = await openBot(w);
  await app.waitUntil(() => w.chatOpened.length === 1);
  expect(w.chatQueries).toEqual([""]);
  expect(app.shows("id:waiting")).toBe(false);
  expect(app.shows("id:stop")).toBe(true);
});

test("a task's chat has no files and no Stop: its field is the one it was", async () => {
  const w = makeStandIn();
  const summary = { id: "t1", owner: { type: "project", id: "p1" }, state: "working", queue: "default", chat: "chat-t1", title: "Task t1", step: "work", createdAt: 1, updatedAt: NOW - MINUTE };
  w.chats["chat-t1"] = { id: "chat-t1", kind: "task", owner: "t1", agent: "claude", task: summary, messages: [person("m1", "Do the work")], questions: [], answered: [], lastEventId: "5" };
  w.details["t1"] = { ...summary, after: [], checks: [], doneBy: "accept", openerMayAccept: false, instructions: [], reports: [] };
  w.inbox = () => ({ body: { items: [{ kind: "task", task: summary }] } });
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  await app.press("id:row:task:t1");
  await app.waitFor("id:draft");
  expect(app.shows("id:add-file")).toBe(false);
  expect(app.shows("id:add-picture")).toBe(false);
  expect(app.shows("id:stop")).toBe(false);
  expect(app.shows("id:send")).toBe(true);
});

test("the field is the phone's: a pill 52 tall with 44 buttons, a card of radius 20 with a chip 44 tall while files are in it; a waiting line is 44 tall", async () => {
  const w = waitingWorld();
  w.answers[`/v1/chats/${CHAT}/uploads`] = () => ({ body: kept("u1", "notes.txt", 4) });
  const app = await openBot(w);
  const field = app.layout("id:message-field");
  expect(field?.height).toBe(52);
  expect(app.viewStyle("id:message-field")?.cornerRadii).toEqual([9999, 9999, 9999, 9999]);
  for (const id of ["add-file", "add-picture", "stop"]) {
    const box = app.layout(`id:${id}`);
    expect([box?.width, box?.height]).toEqual([44, 44]);
  }
  expect(app.layout("id:waiting:w1")?.height).toBeGreaterThanOrEqual(44);
  for (const id of ["edit:w1", "withdraw:w1", "send-now:w1"]) expect(app.layout(`id:${id}`)?.height).toBe(44);
  app.onPick(() => [textFile("notes.txt")]);
  await app.press("id:add-file");
  await app.waitUntil(() => app.texts().includes("4 B"));
  expect(app.viewStyle("id:message-field")?.cornerRadii).toEqual([20, 20, 20, 20]);
  expect(app.layout("id:chip:file-1")?.height).toBe(44);
  expect(app.layout("id:remove:file-1")).toMatchObject({ width: 44, height: 44 });
});

test("in Chinese the words of the field are the desktop's Chinese words", async () => {
  const w = waitingWorld();
  const app = await openBot(w, { languages: ["zh-Hans"] });
  expect(app.accessibility("id:add-file")?.label).toBe("添加文件");
  expect(app.accessibility("id:stop")?.label).toBe("停止");
  expect(app.texts()).toContain("排队 2 条");
});

// A bot's chat is the bot's: its field and its replies carry the bot's name, not the agent's.
const namedWorld = (name: string): StandIn => {
  const w = botWorld({ agent: "pi" }, [person("m1", "Status?"), agent("m2", "On it.")]);
  w.bots = [{ id: "b1", name, agent: "pi", chat: CHAT }];
  return w;
};

for (const [language, field, other] of [
  ["en-US", "Message Tech Lead…", "Message pi…"],
  ["zh-Hans", "给 Tech Lead 发消息…", "给 pi 发消息…"],
] as const) {
  test(`${language}: a bot's chat names the bot in its message field, and signs its replies with its agent's mark and the bot's name`, async () => {
    const app = await openBot(namedWorld("Tech Lead"), { languages: [language] });
    await app.waitFor("id:who:m2");
    expect(app.shows(`text:${field}`)).toBe(true);
    expect(app.shows(`text:${other}`)).toBe(false);
    expect(app.shows("id:who:m2 >> text:Tech Lead")).toBe(true);
    expect(app.shows("id:mark:m2 >> id:agent-mark:pi")).toBe(true);
    // Beside the bot's name the circle is decoration: it is not in the accessibility tree.
    expect(app.accessibility("id:mark:m2")).toBeNull();
    expect(app.shows("id:who:m2 >> text:T")).toBe(false);
    expect(app.shows("id:who:m2 >> text:pi")).toBe(false);
  });
}

test("a session's message in a bot's chat is signed with the bot's name, never its id", async () => {
  const report = { id: "m3", from: "person", text: "Done.", attachments: [], time: 3_000, sender: { type: "session", id: "s1" } };
  const w = botWorld({ agent: "pi" }, [person("m1", "Status?"), report]);
  w.bots = [{ id: "b1", name: "写作助手", agent: "pi", chat: CHAT }];
  const app = await openBot(w);
  await app.waitFor("id:message:m3");
  expect(app.shows("id:message:m3 >> text:写作助手")).toBe(true);
  expect(app.shows("id:message:m3 >> text:b1")).toBe(false);
});

test("a bot renamed while its chat is open shows the new name in the field and on its replies, without a reload", async () => {
  const w = namedWorld("Tech Lead");
  w.streams.push({ body: "", parts: [{ body: event(1, { type: "bot", bot: "b1" }), delay: 5_000 }] });
  const app = await openBot(w);
  await app.waitFor("id:who:m2");
  expect(app.shows("id:who:m2 >> text:Tech Lead")).toBe(true);
  w.bots = [{ id: "b1", name: "Architect", agent: "pi", chat: CHAT }];
  await clockOf(app).runFor(6_000);
  await app.waitFor("id:who:m2 >> text:Architect");
  expect(app.shows("text:Message Architect…")).toBe(true);
  expect(app.shows("id:mark:m2 >> id:agent-mark:pi")).toBe(true);
});

test("a long bot name signs a reply on one line, cut, with the time still beside it", async () => {
  const app = await openBot(namedWorld("A very long bot name that goes on and on and on and on and on and on and on and on and on and on and on and on and on and on"));
  await app.waitFor("id:who:m2");
  const name = app.layout("id:who:m2 >> text:A very long bot name that goes on and on and on and on and on and on and on and on and on and on and on and on and on and on");
  const row = app.layout("id:who:m2");
  expect(name?.height).toBe(22);
  expect((name?.x ?? 0) + (name?.width ?? 0)).toBeLessThanOrEqual((row?.x ?? 0) + (row?.width ?? 0));
  const at = new Date(NOW - 5 * MINUTE);
  const shown = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  expect(app.shows(`id:who:m2 >> text:${shown}`)).toBe(true);
});

// A turn that runs in a bot's chat shows the working line, as a task's chat does.
const readStep = { type: "item", index: 0, at: 0, item: { kind: "tool", name: "read_file", summary: "a.ts", result: "running" } };

for (const [language, thinking, reading, five] of [
  ["en-US", "Thinking", "Reading", "5s"],
  ["zh-Hans", "思考中", "读取", "5 秒"],
] as const) {
  test(`${language}: a bot's chat shows the working line while a turn runs, with the latest step's word and the turn's time`, async () => {
    const w = botWorld();
    w.chatStreams[CHAT] = { body: "", parts: [{ body: event(6, readStep), delay: 5_000 }] };
    const app = await openBot(w, { languages: [language] });
    await app.waitFor("id:working-line");
    expect(app.shows(`id:working-line >> text:${thinking}`)).toBe(true);
    await clockOf(app).runFor(5_000);
    await app.waitFor(`id:working-line >> text:${reading}`);
    expect(app.shows("id:working-line >> text:a.ts")).toBe(true);
    expect(app.shows(`id:working-line >> text:${five}`)).toBe(true);
  });
}

for (const [language, waits, thinking, three] of [
  ["en-US", "waiting for a place", "Thinking", "3s"],
  ["zh-Hans", "等待空位", "思考中", "3 秒"],
] as const) {
  test(`${language}: a round that waits for a place says so with no time, and the time starts when its agent does`, async () => {
    const w = botWorld({ waitsForPlace: true });
    w.chatStreams[CHAT] = { body: "", parts: [{ body: `data: ${JSON.stringify({ type: "place", waits: false, runs: true })}\n\n`, delay: 60_000 }] };
    const app = await openBot(w, { languages: [language] });
    await app.waitFor(`id:working-line >> text:${waits}`);
    expect(w.chatQueries).toEqual(["?include=waiting&include=place"]);
    await clockOf(app).runFor(59_000);
    expect(app.shows(`id:working-line >> text:${waits}`)).toBe(true);
    expect(app.count("id:working-time")).toBe(0);
    await clockOf(app).runFor(1_000);
    await app.waitFor(`id:working-line >> text:${thinking}`);
    await clockOf(app).runFor(3_000);
    await app.waitFor(`id:working-line >> text:${three}`);
  });
}

test("leaving a bot's chat while its turn runs and coming back keeps the turn's time", async () => {
  const app = await openBot(botWorld());
  await app.waitFor("id:working-line");
  await clockOf(app).runFor(5_000);
  await app.waitFor("id:working-line >> text:5s");
  await app.press("id:back");
  await app.waitFor("id:owner:bot:b1");
  await clockOf(app).runFor(3_000);
  await app.press("id:owner:bot:b1");
  await app.waitFor("id:working-line >> text:8s");
});

test("the working dot of a turn is there, and its pulse is low in the middle of a round but stands at full with reduced motion", async () => {
  const app = await openBot(botWorld());
  await app.waitFor("id:working-dot");
  // The harness shows only an animation's end, which for a round is full: the pulse the dot is bound to is read where it moves.
  for (const reducedMotion of [false, true]) {
    const pulse = await open("./pulse-check.tsx", { platform: "ios", clock: {}, reducedMotion });
    // A round is 1600 ms.
    await pulse.clock?.runFor(800);
    await pulse.press("id:read");
    await pulse.waitFor("id:value");
    const value = Number(pulse.texts().find((text) => text !== "read"));
    if (reducedMotion) expect(value).toBe(1);
    else expect(value).toBeLessThan(1);
  }
});

test("the working line of a turn goes when reply text arrives, and when the turn ends", async () => {
  const w = botWorld();
  const reply = { id: "m2", from: "agent", text: "Done.", attachments: [], time: NOW };
  w.chatStreams[CHAT] = {
    body: "",
    parts: [
      { body: event(6, { type: "output", from: 0, text: "Hel" }), delay: 1_000 },
      { body: event(7, { type: "message", message: reply }), delay: 2_000 },
    ],
  };
  const app = await openBot(w);
  await app.waitFor("id:working-line");
  await clockOf(app).runFor(1_000);
  await app.waitFor("text:Hel");
  expect(app.count("id:working-line")).toBe(0);
  await clockOf(app).runFor(1_000);
  await app.waitFor("id:who:m2");
  expect(app.count("id:working-line")).toBe(0);
});

test("the working line of a turn goes when the person stops it", async () => {
  const w = botWorld();
  w.answers[`/v1/chats/${CHAT}/stop`] = () => ({ body: { chat: CHAT, stopped: true } });
  const app = await openBot(w);
  await app.waitFor("id:working-line");
  await app.press("id:stop");
  await app.waitFor("id:working-line", { state: "gone" });
});

test("the working line of a turn goes when the agent asks a question", async () => {
  const w = botWorld();
  const question = { id: "q1", text: "Keep going?", askedAt: 1 };
  w.chatStreams[CHAT] = { body: "", parts: [{ body: event(6, { type: "question", question }), delay: 2_000 }] };
  const app = await openBot(w);
  await app.waitFor("id:working-line");
  await clockOf(app).runFor(2_000);
  await app.waitFor("id:working-line", { state: "gone" });
});

test("a bot's chat with no turn running shows no working line", async () => {
  const app = await openBot(namedWorld("Tech Lead"));
  await app.waitFor("id:who:m2");
  expect(app.count("id:working-line")).toBe(0);
});

const PLACES = ["message:m1", "ended:q1", "message:m2", "message:m3", "message:m4", "message:m5"];

/** The rows among `ids` as they stand on the page, top to bottom. */
const placed = (app: App, ids: readonly string[]): string[] =>
  ids
    .map((id) => ({ id, y: app.layout(`id:${id}`)?.y }))
    .filter((row): row is { id: string; y: number } => row.y !== undefined)
    .sort((a, b) => a.y - b.y)
    .map((row) => row.id);

test("in a bot's chat an open question keeps its card in the dock while messages come, and ended it stays where it was asked", async () => {
  const asked = { id: "q1", text: "Add the project?", askedAt: NOW - 4 * MINUTE, after: "m1", choices: [{ label: "Add" }, { label: "Not now" }] };
  const w = botWorld({ questions: [asked] });
  w.chatStreams[CHAT] = {
    body: "",
    parts: [
      { body: event(6, { type: "message", message: person("m2", "Meanwhile, from the desktop") }), delay: 1_000 },
      { body: event(7, { type: "question-end", question: "q1", reason: "answered" }), delay: 1_000 },
      { body: event(8, { type: "message", message: agent("m3", "Added.") }), delay: 1_000 },
      { body: event(9, { type: "message", message: person("m4", "And then?") }), delay: 1_000 },
      { body: event(10, { type: "message", message: agent("m5", "Nothing more.") }), delay: 1_000 },
    ],
  };
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  await app.press("id:owner:bot:b1");
  await app.waitFor("id:question-card:q1");
  await clockOf(app).runFor(1_000);
  await app.waitFor("id:message:m2");
  // Open: the card stays in the dock below the chat, which has gone on above it; the message field waits.
  expect(app.shows("id:question-card:q1")).toBe(true);
  expect(app.shows("id:message-field")).toBe(false);
  expect(app.shows("id:ended:q1")).toBe(false);
  await clockOf(app).runFor(4_000);
  await app.waitFor("id:message:m5");
  expect(app.shows("id:question-card:q1")).toBe(false);
  expect(app.count("id:ended:q1")).toBe(1);
  expect(placed(app, PLACES)).toEqual(PLACES);
});

test("a bot's chat read again puts a question the agent closed between the same two messages, with its line", async () => {
  const w = botWorld(
    { closed: [{ id: "q1", text: "Add the project?", after: "m2", closedAt: NOW - 4 * MINUTE }] },
    [person("m1", "Anything tomorrow morning?"), agent("m2", "Added."), person("m3", "And then?")],
  );
  const app = await openBot(w);
  await app.waitFor("id:message:m3");
  expect(app.texts()).toContain("No longer open");
  const order = ["message:m1", "message:m2", "ended:q1", "message:m3"];
  expect(placed(app, order)).toEqual(order);
});

test("a bot's chat read again puts an answered question after the message before it", async () => {
  const w = botWorld(
    {
      answered: [{ id: "q1", text: "Add the project?", answer: { choices: ["Add"] }, after: "m1", answeredAt: NOW - 4 * MINUTE }],
    },
    [person("m1", "Anything tomorrow morning?"), person("m2", "Also"), agent("m3", "Added."), person("m4", "And then?"), agent("m5", "Nothing more.")],
  );
  const app = await openBot(w);
  await app.waitFor("id:message:m5");
  expect(app.texts()).toContain("Answered: Add");
  expect(placed(app, PLACES)).toEqual(PLACES);
});
