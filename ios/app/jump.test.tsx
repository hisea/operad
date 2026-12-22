// Headless tests of the button that jumps to the end of a chat or a running output on the phone (`nsh test
// jump.test.tsx`), boards ios/design/boards/ChatJump*. The rules of when it shows and wears its dot are
// desktop/test/logic/jump.test.ts.
import { expect, open, test, type App } from "nsh/test";
import { event, makeStandIn, routes, SERVER, TOKEN, type StandIn } from "./stand-in";
import { chained, longChat, NOW, withFindings } from "./steps-fixture";

const SERVICE = "io.operad.ios.next";

async function openTask(w: StandIn, options: { readonly languages?: string[] } = {}): Promise<App> {
  const keychain = new Map<string, string>([[SERVER, TOKEN]]);
  const app = await open("./App.tsx", {
    platform: "ios",
    clock: { time: NOW },
    storage: { settings: JSON.stringify({ address: SERVER }) },
    network: routes(w),
    ...(options.languages === undefined ? {} : { localeSettings: { languages: options.languages } }),
    modules: {
      "nsh-keychain": {
        "Keychain.get": (service: string, account: string) => (service === SERVICE ? (keychain.get(account) ?? null) : null),
        "Keychain.set": () => undefined,
        "Keychain.delete": () => undefined,
      },
    },
  });
  await app.waitFor("id:row:task:t1");
  await app.press("id:row:task:t1");
  await app.waitFor("id:task-page");
  return app;
}

const later = (id: string, text = `A later message ${id}.`) => event(6, { type: "message", message: { id, from: "agent", text, attachments: [], time: NOW } });

/** A task chat of 60 messages; `after` is what its stream sends after that many milliseconds. */
function world(after?: { readonly delay: number; readonly body: string }, question = false): StandIn {
  const w = makeStandIn();
  longChat(w);
  if (question) w.chats["chat-t1"] = { ...(w.chats["chat-t1"] as Record<string, unknown>), questions: [{ id: "q1", text: "Keep old chats?", askedAt: 1, freeText: true }] };
  if (after !== undefined) w.chatStreams["chat-t1"] = { body: "", parts: [after] };
  return w;
}

async function openChat(w: StandIn, options: { readonly languages?: string[] } = {}): Promise<App> {
  const app = await openTask(w, options);
  await app.waitFor("id:message:m59");
  return app;
}

const inView = (app: App, id: string): boolean => {
  const list = app.layout("id:messages");
  const row = app.layout(`id:message:${id}`);
  return list !== null && row !== null && !row.clipped && row.y + row.height <= list.y + list.height + 0.5;
};
const places = (app: App): string =>
  Array.from({ length: 61 }, (_, i) => `m${i}`)
    .flatMap((id) => {
      const box = app.layout(`id:message:${id}`);
      return box === null || box.clipped ? [] : [`${id}@${box.y}`];
    })
    .join(" ");
const near = (value: number, wanted: number): boolean => Math.abs(value - wanted) <= 1;

test("nothing at the end or within one screen of it; from further the button shows, 36 seen and 44 to press, centred, 12 above the field, taking no room", async () => {
  const app = await openChat(world());
  const height = app.layout("id:messages")?.height ?? 0;
  expect(app.shows("id:jump")).toBe(false);
  await app.scroll("id:messages", -(height - 10));
  expect(app.shows("id:jump")).toBe(false);
  await app.scroll("id:messages", -20);
  await app.waitFor("id:jump");
  const button = app.layout("id:jump");
  const face = app.layout("id:jump-face");
  const field = app.layout("id:draft");
  const foot = app.layout("id:foot");
  const list = app.layout("id:messages");
  expect(button !== null && face !== null && field !== null && foot !== null && list !== null).toBe(true);
  if (button === null || face === null || field === null || foot === null || list === null) return;
  expect([button.width, button.height]).toEqual([44, 44]);
  expect([face.width, face.height]).toEqual([36, 36]);
  expect(near(face.x + 18, (app.layout("id:task-page")?.width ?? 0) / 2)).toBe(true);
  expect(near(foot.y - (face.y + face.height), 12)).toBe(true);
  expect(list.height).toBe(height);
  expect(app.accessibility("id:jump")?.label).toBe("Jump to the latest");
  await app.scroll("id:messages", 40);
  await app.waitFor("id:jump", { state: "gone" });
});

test("a press from the top, whose rows were never drawn, is at the very end, and a new message is followed again", async () => {
  const app = await openChat(world({ delay: 30_000, body: later("m60") }));
  await app.scroll("id:messages", -100_000);
  await app.waitFor("id:jump");
  await app.press("id:jump");
  await app.waitFor("id:jump", { state: "gone" });
  expect(inView(app, "m59")).toBe(true);
  await app.clock?.runFor(30_000);
  await app.waitFor("id:message:m60");
  expect(inView(app, "m60")).toBe(true);
  expect(app.shows("id:jump")).toBe(false);
});

test("a message that comes while the person reads above moves nothing and puts the dot, in Chinese too", async () => {
  for (const [languages, plain, fresh] of [
    [["en-US"], "Jump to the latest", "Jump to the latest, new messages below"],
    [["zh-CN"], "跳到最新", "跳到最新，下面有新消息"],
  ] as const) {
    const app = await openChat(world({ delay: 5_000, body: later("m60", "A new message.\n\nWith more lines.") }), { languages: [...languages] });
    await app.scroll("id:messages", -1_500);
    await app.waitFor("id:jump");
    expect(app.accessibility("id:jump")?.label).toBe(plain);
    expect(app.shows("id:jump-dot")).toBe(false);
    const before = places(app);
    expect(before).not.toBe("");
    await app.clock?.runFor(6_000);
    await app.waitFor("id:jump-dot");
    expect(places(app)).toBe(before);
    expect(app.accessibility("id:jump")?.label).toBe(fresh);
    app.dispose();
  }
});

test("the button goes up with the keyboard, over the field as before", async () => {
  const app = await openChat(world());
  await app.scroll("id:messages", -100_000);
  await app.waitFor("id:jump");
  const gap = (): number => (app.layout("id:foot")?.y ?? 0) - ((app.layout("id:jump-face")?.y ?? 0) + 36);
  const at = app.layout("id:jump-face")?.y ?? 0;
  await app.setKeyboardHeight(300);
  await app.waitUntil(() => (app.layout("id:jump-face")?.y ?? at) < at - 200);
  expect(near(gap(), 12)).toBe(true);
});

test("with a question docked the button stands above the dock", async () => {
  const app = await openChat(world(undefined, true));
  await app.waitFor("id:question-dock");
  await app.scroll("id:messages", -1_500);
  await app.waitFor("id:jump");
  const face = app.layout("id:jump-face");
  const dock = app.layout("id:question-dock");
  expect(face !== null && dock !== null && near(dock.y - (face.y + face.height), 12)).toBe(true);
});

test("a run opened just above the end of the chat does not bring the button under the finger; it comes with the next scroll", async () => {
  const w = makeStandIn();
  longChat(w);
  const chat = w.chats["chat-t1"] as { readonly messages: readonly unknown[] };
  const items = Array.from({ length: 60 }, (_, i) => ({ kind: "tool", name: i % 2 === 0 ? "read_file" : "run_command", summary: `call ${i}`, result: "ok" }));
  w.chats["chat-t1"] = { ...chat, messages: [...chat.messages, { id: "run", from: "agent", text: "Done.", attachments: [], time: NOW, items }] };
  const app = await openTask(w);
  await app.waitFor("id:message:run");
  // Away from the end, where the list does not follow it, and within a screen of it.
  await app.scroll("id:messages", -200);
  expect(app.shows("id:jump")).toBe(false);
  await app.press("text:60 steps");
  await app.waitFor("text:call 59");
  expect(app.shows("id:jump")).toBe(false);
  await app.scroll("id:messages", -30);
  await app.waitFor("id:jump");
});

test("after another step and back the reading place and the button are as they were, with the dot for what came meanwhile", async () => {
  const app = await openChat(world({ delay: 2_000, body: later("m60") }));
  await app.scroll("id:messages", -1_500);
  await app.waitFor("id:jump");
  const before = places(app);
  await app.press("id:step:check");
  await app.waitFor("id:link-log");
  await app.clock?.runFor(2_500);
  await app.press("id:step:code");
  await app.waitFor("id:jump-dot");
  expect(places(app)).toBe(before);
});

test("a long page of a step, at its top as it opens, has the button, and the press reaches its end", async () => {
  const w = makeStandIn();
  const findings = Array.from({ length: 30 }, (_, i) => ({ severity: "minor", file: `f${i}.ts`, line: i, summary: `Finding ${i}`, fix: "Mend it." }));
  chained(w, "done", { links: withFindings(findings) });
  const app = await openTask(w);
  await app.press("id:step:review");
  await app.waitFor("id:jump");
  expect(app.shows("id:jump-dot")).toBe(false);
  const face = app.layout("id:jump-face");
  const panel = app.layout("id:step-panel");
  // No field under a step's page: 16 above the foot.
  const foot = app.layout("id:foot");
  expect(face !== null && foot !== null && near(foot.y - (face.y + face.height), 16)).toBe(true);
  await app.press("id:jump");
  await app.waitFor("id:jump", { state: "gone" });
  const runs = app.layout("id:step-chat");
  expect(runs !== null && panel !== null && runs.y + runs.height <= panel.y + panel.height).toBe(true);
});

test("a running command's page: a press goes to the end, new output is followed there, and a reader above gets the dot and is not moved", async () => {
  const w = makeStandIn();
  // Commands long enough above the output that the page scrolls; the check still runs.
  const commands = Array.from({ length: 200 }, (_, i) => `bun test part-${i}`);
  const sent = chained(w, "done");
  chained(w, "done", {
    chain: sent.chain.map((step) => (step.kind === "check" ? { ...step, commands } : step)),
    links: sent.links.map((link) => (link.number === 2 ? { ...link, state: "open", endedAt: undefined } : link)),
    state: "working",
  });
  const wrote = (lines: number): void => {
    const output = Array.from({ length: lines }, (_, i) => `out ${i}`).join("\n");
    w.details["t1/links/2/output"] = { number: 2, kind: "check", state: "open", output };
  };
  wrote(2);
  const app = await openTask(w);
  await app.press("id:step:check");
  await app.waitFor("id:link-log");
  await app.waitFor("id:jump");
  expect(app.shows("id:jump-dot")).toBe(false);
  const atEnd = (): boolean => {
    const box = app.layout("id:link-output");
    const panel = app.layout("id:step-panel");
    return box !== null && panel !== null && !box.clipped && box.y + box.height <= panel.y + panel.height + 0.5;
  };
  await app.press("id:jump");
  await app.waitFor("id:jump", { state: "gone" });
  expect(atEnd()).toBe(true);
  wrote(8);
  await app.clock?.runFor(1_000);
  await app.waitUntil(() => app.texts().some((line) => line.includes("out 7")));
  expect(atEnd()).toBe(true);
  expect(app.shows("id:jump")).toBe(false);
  await app.scroll("id:step-panel", -900);
  await app.waitFor("id:jump");
  expect(app.shows("id:jump-dot")).toBe(false);
  const place = app.layout("id:step-command")?.y;
  wrote(20);
  await app.clock?.runFor(1_000);
  await app.waitFor("id:jump-dot");
  expect(app.layout("id:step-command")?.y).toBe(place);
});
