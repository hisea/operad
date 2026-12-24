// `nsh test`: the card of /queues, /today and /doctor in a chat (boards CommandCard, CommandQueues, CommandToday,
// CommandDoctor), on commandcard-check.tsx: the list "/", each state of the boards, what it reads again and when, and
// that nothing of it is sent.
import { expect, open, test } from "nsh/test";
import { toTop } from "../test/to-top";

async function page(options: { kind?: "bot" | "project"; example?: string; without?: string[]; messages?: number; language?: "en-US" | "zh-CN"; height?: number; width?: number; node?: string; parts?: boolean; theme?: "light" | "dark" } = {}) {
  return open("./commandcard-check.tsx", {
    platform: "macos",
    width: options.width ?? 900,
    height: options.height ?? 1100,
    clock: {},
    ...(options.theme === undefined ? {} : { colorScheme: options.theme }),
    host: {
      params: {
        ...(options.kind === undefined ? {} : { kind: options.kind }),
        ...(options.example === undefined ? {} : { example: options.example }),
        ...(options.without === undefined ? {} : { without: options.without }),
        ...(options.messages === undefined ? {} : { messages: options.messages }),
        ...(options.node === undefined ? {} : { node: options.node }),
        ...(options.parts === true ? { parts: "yes" } : {}),
      },
    },
    localeSettings: { languages: [options.language ?? "en-US"] },
  });
}

type App = Awaited<ReturnType<typeof page>>;

/** The message field of this chat: a bot's and a project's have their own. */
const field = async (app: App, text: string): Promise<void> => {
  await app.type("id:draft", text);
};

/** Opens a card as a person does: its name in the field, then Return. */
async function command(app: App, name: "/queues" | "/today" | "/doctor" | "/usage"): Promise<void> {
  await field(app, name);
  await app.waitFor(`id:command:${name}`);
  await app.keyboard.press("Enter");
  await app.waitFor("id:command-card");
}

const has = (app: App, text: string): boolean => app.texts().some((line) => line.includes(text));

for (const kind of ["bot", "project"] as const) {
  test(`"/" in a ${kind}'s chat lists the four commands, each with its line`, async () => {
    const app = await page({ kind });
    await field(app, "/");
    await app.waitFor("id:command:/queues");
    expect(app.shows("id:command:/today")).toBe(true);
    expect(app.shows("id:command:/doctor")).toBe(true);
    expect(app.texts()).toContain("Show the queues and what waits in them");
    expect(app.texts()).toContain("Show what happened today");
    expect(app.texts()).toContain("Check the server and what it connects to");
    expect(app.texts()).toContain("Show what is left of each plan");
    await app.keyboard.press("Escape");
    await app.waitFor("id:commands", { state: "gone" });
  });
}

test("with no card the chat ends where it did before: nothing is kept for one, before it opens or after it closes", async () => {
  const app = await page({ kind: "project" });
  await app.waitFor("text:message number 0");
  const under = (): number => {
    const list = app.layout("id:messages");
    const last = app.layout("id:message:m0");
    return list === null || last === null ? -1 : Math.round(list.y + list.height - (last.y + last.height));
  };
  const before = under();
  await command(app, "/today");
  await app.press("id:card-close");
  await app.waitFor("id:command-card", { state: "gone" });
  expect(under()).toBe(before);
  // The gap between two rows of the list is 24: a slot kept for a card would add it.
  // The list's gap of 24, the working line of 20 and the list's padding of 16: no place is kept for a card.
  expect(before).toBe(60);
});

test("a server without one of the reads does not list its command", async () => {
  const app = await page({ kind: "project", without: ["queues", "doctor"] });
  await field(app, "/");
  await app.waitFor("id:command:/today");
  expect(app.shows("id:command:/queues")).toBe(false);
  expect(app.shows("id:command:/doctor")).toBe(false);
});

test("the arrows and Return choose a command; nothing is sent, and the field is empty", async () => {
  const app = await page({ kind: "project" });
  await field(app, "/");
  await app.waitFor("id:command:/queues");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("Enter");
  await app.waitFor("id:command-card");
  expect(app.accessibility("id:command-card")?.label).toBe("/today");
  expect(app.value("id:draft")).toBe("");
  expect(app.value("id:calls") ?? app.texts().join(" ")).not.toContain("sent:");
});

test("/queues in a bot's chat shows every project apart, with what each queue does", async () => {
  const app = await page({ kind: "bot" });
  await command(app, "/queues");
  await app.waitFor("id:queue:operad/claude");
  expect(app.shows("id:card-project:operad")).toBe(true);
  expect(app.shows("id:card-project:atlas")).toBe(true);
  expect(app.texts()).toContain("Only you see this");
  expect(app.accessibility("id:card-close")?.label).toBe("Close");
  expect(app.accessibility("id:places:operad/claude")?.label).toBe("2 of 3 places taken");
  expect(app.texts()).toContain("2/3");
  expect(app.texts()).toContain("62% left");
  expect(app.texts()).toContain("mini");
  expect(app.texts()).toContain("Online");
  expect(app.shows("id:queue:operad/review")).toBe(true);
  expect(app.accessibility("id:card-row:operad/claude:261222-k4tn")?.role).toBe("link");
  expect(app.texts()).toContain("12m");
  expect(app.texts()).toContain("waiting for tasks: ");
});

test("/queues in a project's chat shows only that project, without a heading", async () => {
  const app = await page({ kind: "project" });
  await command(app, "/queues");
  await app.waitFor("id:queue:operad/claude");
  expect(app.shows("id:queue:atlas/claude")).toBe(false);
  expect(app.shows("id:card-project:atlas")).toBe(false);
  expect(app.texts()).not.toContain("operad");
  expect(app.texts().join(" ")).toContain("queues:operad");
});

test("a node that is away says when it was last seen", async () => {
  const app = await page({ kind: "project", example: "offline" });
  await command(app, "/queues");
  await app.waitFor("id:node:operad/pi");
  expect(app.texts()).toContain("Last seen 12m ago");
  // Its queue stays, and its task waits with the reason.
  expect(app.shows("id:card-row:operad/pi:261222-w9qe")).toBe(true);
  expect(has(app, "does not answer")).toBe(true);
});

test("in the narrowest chat a long machine name is cut and its state stays whole", async () => {
  const name = "build-linux-arm64-02-in-the-back-room-of-the-office-behind-the-printer";
  const app = await page({ kind: "project", example: "offline", width: 360, node: name });
  await command(app, "/queues");
  await app.waitFor("id:node:operad/pi");
  const card = app.layout("id:command-card");
  const machine = app.layout("id:node-name:operad/pi");
  const state = app.layout("id:node-state:operad/pi");
  expect(app.texts()).toContain("Last seen 12m ago");
  // One line each: the name has what the line leaves it, the state after it keeps its own width.
  expect([machine?.height, state?.height]).toEqual([16, 16]);
  expect(machine?.width ?? 0).toBeGreaterThan(100);
  expect((machine?.x ?? 0) + (machine?.width ?? 0)).toBeLessThan(state?.x ?? 0);
  expect((state?.x ?? 999) + (state?.width ?? 999)).toBeLessThanOrEqual((card?.x ?? 0) + (card?.width ?? 0));
  expect(state?.width ?? 0).toBeGreaterThan(90);
});

test("a queue with nothing in it is one line", async () => {
  const app = await page({ kind: "project", example: "idle" });
  await command(app, "/queues");
  await app.waitFor("id:queue:operad/claude");
  expect(app.shows("id:queue:operad/review")).toBe(true);
  expect(app.texts()).toContain("0/3");
  expect(app.shows("id:card-row:operad/claude:261222-k4tn")).toBe(false);
});

test("a task whose checks run stands in both queues, each with its command, its own queue named", async () => {
  const app = await page({ kind: "project", example: "shared" });
  await command(app, "/queues");
  await app.waitFor("id:card-row:operad/checks:261222-m2xa");
  expect(app.accessibility("id:places:operad/pi")?.label).toBe("1 of 1 places taken");
  expect(app.texts()).toContain("Queue pi");
  expect(app.texts()).toContain("bun test");
  expect(app.texts()).toContain("bun run lint");
  expect(app.texts()).toContain("Running checks");
});

test("/today in a bot's chat keeps the projects apart", async () => {
  const app = await page({ kind: "bot" });
  await command(app, "/today");
  await app.waitFor("id:card-project:atlas");
  expect(app.shows("id:card-project:operad")).toBe(true);
  expect(app.texts()).toContain("operad");
  expect(app.texts()).toContain("atlas");
});

test("of what waits the first three show, and N more shows the rest", async () => {
  const app = await page({ kind: "project" });
  await command(app, "/queues");
  await app.waitFor("id:more:operad/pi");
  expect(app.shows("id:card-row:operad/pi:261222-bbbb")).toBe(true);
  expect(app.shows("id:card-row:operad/pi:261222-cccc")).toBe(false);
  expect(app.texts()).toContain("2 more");
  await app.press("id:more:operad/pi");
  await app.waitFor("id:card-row:operad/pi:261222-dddd");
  expect(app.shows("id:more:operad/pi")).toBe(false);
});

test("a line of a task opens the task", async () => {
  const app = await page({ kind: "project" });
  await command(app, "/queues");
  await app.press("id:card-row:operad/claude:261222-p8wd");
  expect(app.texts()).toContain("went 261222-p8wd");
});

test("the card is the last thing in the chat, above the field, with no scroll of its own", async () => {
  const app = await page({ kind: "project" });
  await command(app, "/queues");
  const card = app.layout("id:command-card");
  const message = app.layout("id:messages");
  const input = app.layout("id:draft");
  if (card === null || card === undefined || message === null || message === undefined || input === null || input === undefined) throw new Error("not laid out");
  expect(card.y + card.height).toBeLessThanOrEqual(input.y);
  expect(card.y).toBeGreaterThanOrEqual(message.y);
});

test("opening a card does not move what is read further up", async () => {
  const app = await page({ kind: "project", messages: 60, height: 700 });
  await app.waitFor("id:messages");
  await app.scroll("id:messages", -600);
  const seen = app.texts().find((line) => /^message number \d+$/.test(line));
  if (seen === undefined) throw new Error("no message");
  const before = app.layout(`text:${seen}`)?.y;
  await field(app, "/queues");
  await app.waitFor("id:command:/queues");
  await app.keyboard.press("Enter");
  await app.wait(500);
  expect(app.layout(`text:${seen}`)?.y).toBe(before);
  // The card is there, at the chat's end.
  await app.scroll("id:messages", 100_000);
  await app.waitFor("id:command-card");
});

test("Close takes the card away, and another command puts its card in place of the first", async () => {
  const app = await page({ kind: "project" });
  await command(app, "/queues");
  await command(app, "/today");
  await app.waitFor("id:card-section:merged");
  expect(app.shows("id:queue:operad/claude")).toBe(false);
  await app.press("id:card-close");
  await app.wait(200);
  await app.waitFor("id:command-card", { state: "gone" });
});

test("the card reads again when the change stream says so, not by a timer", async () => {
  const app = await page({ kind: "project" });
  await command(app, "/queues");
  await app.waitFor("id:queue:operad/claude");
  await app.press("id:ctl:places");
  await app.wait(60_000);
  expect(app.texts()).toContain("2/3");
  await app.press("id:ctl:emit-queues");
  await app.wait(300);
  expect(app.texts()).toContain("2/4");
});

test("the times run on the app's clock", async () => {
  const app = await page({ kind: "project" });
  await command(app, "/queues");
  await app.waitFor("id:queue:operad/claude");
  expect(app.texts()).toContain("3m");
  await app.wait(120_000);
  expect(app.texts()).toContain("5m");
});

test("a read that fails says so with Try again, and keeps what it showed", async () => {
  const app = await page({ kind: "project" });
  await command(app, "/queues");
  await app.waitFor("id:queue:operad/claude");
  await app.press("id:ctl:fail");
  await app.press("id:ctl:reconnect");
  await app.wait(300);
  await app.waitFor("id:card-failed");
  expect(has(app, "the server does not answer")).toBe(true);
  expect(app.shows("id:queue:operad/claude")).toBe(true);
  await app.press("id:ctl:mend");
  await app.press("id:card-retry");
  await app.wait(300);
  await app.waitFor("id:card-failed", { state: "gone" });
});

test("/today says the counts, what waits, what was merged and what was sent back", async () => {
  const app = await page({ kind: "project" });
  await command(app, "/today");
  await app.waitFor("id:card-section:waiting");
  for (const text of ["Working", "Opened today", "Waiting for you", "Merged today", "Sent back most", "16:42", "2h 10m", "sent back 3 times", "waiting for you to accept the task"]) expect(app.texts()).toContain(text);
  await app.press("id:card-row:merged:261222-h7mc");
  expect(app.texts()).toContain("went 261222-h7mc");
});

test("/today on a day with nothing says so under the counts", async () => {
  const app = await page({ kind: "project", example: "nothing" });
  await command(app, "/today");
  await app.waitFor("text:Nothing here");
  expect(app.shows("id:card-section:waiting")).toBe(false);
  expect(app.texts()).toContain("Opened today");
});

test("/doctor with nothing wrong says No problems and one row for each thing", async () => {
  const app = await page({ kind: "project" });
  await command(app, "/doctor");
  await app.waitFor("id:card-check:server");
  for (const text of ["No problems", "0.9.2", "up 3d 4h", "No errors", "48 MB", "claude, codex", "2 ready", "1 running", "Connected", "Running", "operad.example.ts.net", "1 folder found", "12.4 GB used by operad", "212 GB free"]) {
    expect(has(app, text)).toBe(true);
  }
  expect(app.accessibility("id:command-card")?.label).toBe("/doctor");
});

test("/doctor puts the problems first, each with what to do", async () => {
  const app = await page({ kind: "project", example: "problems" });
  await command(app, "/doctor");
  await app.waitFor("id:card-check:server");
  expect(app.texts()).toContain("2 problems");
  expect(app.texts()).toContain("Telegram refuses the token of the bot Assistant");
  expect(app.texts()).toContain("Paste a new token in Settings, Telegram.");
  expect(app.texts()).toContain("The folder of harbor is missing");
  expect(app.texts()).toContain("It was at ~/code/harbor. Put the folder back, or remove the project.");
  const problem = app.layout("text:The folder of harbor is missing");
  const row = app.layout("id:card-check:server");
  expect(problem !== null && problem !== undefined && row !== null && row !== undefined && problem.y < row.y).toBe(true);
});

test("the card speaks Chinese in Chinese, and draws in the dark theme", async () => {
  const app = await page({ kind: "project", language: "zh-CN", theme: "dark" });
  await command(app, "/queues");
  await app.waitFor("id:queue:operad/claude");
  expect(app.texts()).toContain("只有你能看到");
});

test("in a chat that shows only its newest messages \"/\" and the card work, and older ones read in above move nothing", async () => {
  const app = await page({ kind: "project", messages: 100, height: 700, parts: true });
  await app.waitFor("id:message:m99");
  expect(has(app, "read:newest")).toBe(true);
  await command(app, "/today");
  await toTop(app);
  await app.waitUntil(() => has(app, "read:m60"));
  const before = app.layout("id:message:m60")?.y;
  expect(before).toBeDefined();
  expect(app.shows("id:message:m59")).toBe(false);
  await app.press("id:ctl:older");
  await app.wait(1_000);
  expect(app.layout("id:message:m60")?.y).toBe(before);
  await app.scroll("id:messages", -300);
  await app.waitFor("id:message:m59");
  // The card is still the last thing in the chat, and there is one.
  await app.scroll("id:messages", 100_000);
  await app.waitFor("id:command-card");
  await app.waitFor("id:message:m99");
  const card = app.layout("id:command-card");
  const last = app.layout("id:message:m99");
  expect(card?.y ?? 0).toBeGreaterThanOrEqual((last?.y ?? 0) + (last?.height ?? 0));
  expect(app.texts().filter((text) => text === "Only you see this")).toHaveLength(1);
});

// ---------------------------------------------------------------- /usage

const WARN = { light: "#9c5600ff" };
const ERR = { light: "#c3242cff" };

test("/usage: each plan with its windows, what is left as a bar and in words, and the tightest beside the command", async () => {
  const app = await page({ theme: "light" });
  await command(app, "/usage");
  await app.waitFor("id:usage:codex");
  expect(app.accessibility("id:command-card")?.label).toBe("/usage");
  for (const text of ["Claude", "Max 20x", "Codex", "Pro", "5h", "7d", "7d, Opus", "62% left", "71% left", "41% left", "resets in 2h 5m", "resets in 3d 4h", "Codex 5h 41% left"]) expect(app.texts()).toContain(text);
  expect(app.accessibility("id:usage-row:claude:0")?.label).toBe("5h, 62% left, resets in 2h 5m");
  const bar = app.layout("id:usage-bar:claude:0");
  const fill = app.layout("id:usage-fill:claude:0");
  expect(bar?.height).toBe(6);
  expect(app.viewStyle("id:usage-bar:claude:0")?.boxShadow?.[0]).toMatchObject({ x: 0, y: 0, blur: 0, spread: 1, inset: true });
  expect(Math.round(((fill?.width ?? 0) / (bar?.width ?? 1)) * 100)).toBe(62);
  expect(app.layout("id:usage-row:claude:0")?.height).toBe(28);
  expect(app.value("id:draft")).toBe("");
  expect(app.texts().join(" ")).not.toContain("sent:");
});

test("/usage: a low window is in the colour of a warning, a used up one says Limit reached with an empty bar", async () => {
  const app = await page({ example: "limit", theme: "light" });
  await command(app, "/usage");
  await app.waitFor("id:usage:codex");
  expect(app.texts()).toContain("Limit reached");
  expect(app.texts()).toContain("Codex 7d limit reached");
  expect(app.spanStyle("text:Codex 7d limit reached")?.color).toBe(ERR.light);
  expect(app.spanStyle("text:Limit reached")?.color).toBe(ERR.light);
  expect(app.layout("id:usage-fill:codex:1")?.width ?? 0).toBe(0);
  expect(app.spanStyle("text:12% left")?.color).toBe(WARN.light);
  expect(app.viewStyle("id:usage-fill:claude:0")?.backgroundColor).toBe(WARN.light);
  expect(app.spanStyle("text:38% left")?.color).not.toBe(WARN.light);
});

test("/usage: old numbers say when they were read and do not count beside the command; an unreadable plan has its reason and no rows", async () => {
  const app = await page({ example: "old", theme: "light" });
  await command(app, "/usage");
  await app.waitFor("id:usage:grok");
  for (const text of ["Not current, read 12m ago", "Not current: grok is not logged in", "no numbers yet"]) expect(app.texts()).toContain(text);
  expect(app.shows("id:card-head")).toBe(false);
  expect(app.shows("id:usage-row:claude:0")).toBe(true);
  expect(app.shows("id:usage-row:grok:0")).toBe(false);
  expect(app.shows("id:usage:opencode-go >> id:agent-mark:opencode-go")).toBe(true);
  expect(app.spanStyle("text:Not current, read 12m ago")?.color).toBe(WARN.light);
});

test("/usage: eight windows are eight rows", async () => {
  const app = await page({ example: "eight" });
  await command(app, "/usage");
  await app.waitFor("id:usage-row:claude:7");
  expect(app.texts()).toContain("Claude w6 18% left");
});

test("/usage opened again shows what was read at once, then the fresh read; a change of queues asks nothing", async () => {
  const app = await page();
  await command(app, "/usage");
  await app.waitFor("text:62% left");
  await app.press("id:card-close");
  await app.waitFor("id:command-card", { state: "gone" });
  await app.press("id:ctl:used");
  await app.press("id:ctl:hold");
  await command(app, "/usage");
  expect(app.texts()).toContain("62% left");
  await app.press("id:ctl:release");
  await app.waitFor("text:33% left");
  const reads = () => app.texts().join(" ").split("usage:all").length - 1;
  const before = reads();
  await app.press("id:ctl:emit-queues");
  await app.wait(60_000);
  expect(reads()).toBe(before);
});

test("/usage: the bar track may shrink below its old minimum in the narrowest chat", async () => {
  const app = await page({ width: 360 });
  await command(app, "/usage");
  await app.waitFor("id:usage-row:claude:2");
  expect(app.layout("id:usage-bar:claude:0")?.width ?? 0).toBeLessThan(40);
});

test("/usage in Chinese", async () => {
  const app = await page({ example: "limit", language: "zh-CN" });
  await command(app, "/usage");
  await app.waitFor("id:usage:codex");
  for (const text of ["已到上限", "Codex 7d 已到上限", "剩余 12%", "45 分钟后重置"]) expect(app.texts()).toContain(text);
});

for (const language of ["en-US", "zh-CN"] as const) {
  test(`/usage in ${language}: the longest time to a reset is one line inside its row, and the bars are of one length`, async () => {
    const app = await page({ example: "long", language });
    await command(app, "/usage");
    await app.waitFor("id:usage-row:claude:4");
    const bars = [0, 1, 2, 3, 4].map((at) => app.layout(`id:usage-bar:claude:${at}`)?.width ?? 0);
    expect(new Set(bars.map((width) => Math.round(width))).size).toBe(1);
    for (const at of [0, 1, 2, 3, 4]) {
      const reset = app.layout(`id:usage-reset:claude:${at}`);
      const share = app.layout(`id:usage-share:claude:${at}`);
      expect(reset?.height ?? 99).toBeLessThanOrEqual(share?.height ?? 0);
      expect(app.layout(`id:usage-row:claude:${at}`)?.height).toBe(28);
      expect(reset?.x ?? 0).toBeGreaterThanOrEqual((share?.x ?? 0) + (share?.width ?? 0));
    }
  });
}

// A read of the plans moves nothing: not a chip of the agents' line, and not a row under it.
const PLACES = ["id:command-card", "id:card-agents", "id:card-agent:claude", "id:card-agent:codex", "id:card-agent:pi", "id:queue:operad/claude", "id:card-row:operad/claude:261222-k4tn"];
const places = (app: App) => PLACES.map((id) => app.layout(id));

/** A card that is open with the plans read, and a minute on: the next change of the queues reads them again. */
async function readAgain(app: App, control: string): Promise<void> {
  await command(app, "/queues");
  await app.waitFor("text:62% left");
  await app.wait(60_000);
  await app.press(control);
  await app.press("id:ctl:hold");
  await app.press("id:ctl:emit-queues");
  await app.wait(1_000);
}

const MOVES: readonly { readonly name: string; readonly before: (app: App) => Promise<void>; readonly after: (app: App) => Promise<unknown> }[] = [
  {
    name: "nothing known, then numbers",
    before: async (app) => {
      await app.press("id:ctl:hold");
      await command(app, "/queues");
    },
    after: (app) => app.waitFor("text:62% left"),
  },
  {
    name: "known numbers, then one of another width",
    before: async (app) => {
      await command(app, "/queues");
      await app.waitFor("text:62% left");
      await app.press("id:card-close");
      await app.waitFor("id:command-card", { state: "gone" });
      await app.press("id:ctl:low");
      await app.press("id:ctl:hold");
      await command(app, "/queues");
    },
    after: (app) => app.waitFor("text:5% left"),
  },
  { name: "an agent with no plan gets one at a later read", before: (app) => readAgain(app, "id:ctl:pi-plan"), after: (app) => app.waitFor("text:9% left") },
  { name: "an agent's plan goes away", before: (app) => readAgain(app, "id:ctl:codex-gone"), after: (app) => app.waitFor("text:41% left", { state: "gone" }) },
];

for (const width of [360, 440, 520, 900]) {
  for (const move of MOVES) {
    test(`/queues at width ${width}: ${move.name}, and no line moves`, async () => {
      const app = await page({ width });
      await move.before(app);
      await app.waitFor("id:queue:operad/claude");
      const before = places(app);
      await app.press("id:ctl:release");
      await move.after(app);
      expect(places(app)).toEqual(before);
    });
  }
}
