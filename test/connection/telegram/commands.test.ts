/** /queues, /today, /doctor and /usage typed in Telegram: who is answered, what the text says and that no chat stores it. */

import { afterAll, describe, expect, test } from "bun:test";
import { commandAnswers, doctorText, messagesOf, queuesText, telegramCommandOf, todayText, usageText, type TelegramCommand, type QueuesRead, type TodayRead } from "../../../src/connection/telegram/commands.ts";
import { taskReasonLine } from "../../../src/connection/lines.ts";
import type { DoctorCheck } from "../../../src/connection/doctor.ts";
import { cleanupTempRoots } from "../../support.ts";
import { createTelegramWorld, FakeApi, telegramSource, update } from "./support.ts";

afterAll(cleanupTempRoots);

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;

const task = (id: string, held: boolean, minutes: number, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Title ${id}`,
  state: held ? ("working" as const) : ("queued" as const),
  queue: "claude",
  since: NOW - minutes * MINUTE,
  held,
  ...(held ? {} : { reason: "waiting for a place" }),
  ...extra,
});

describe("the command a message is", () => {
  const rows: readonly (readonly [string, TelegramCommand | undefined])[] = [
    ["/queues", "queues"],
    ["  /today  ", "today"],
    ["/doctor@test_bot", "doctor"],
    ["/queues now", undefined],
    ["show /queues", undefined],
    ["/usage", "usage"],
    ["/usage@test_bot", "usage"],
    ["/usage now", undefined],
    ["/Queues", undefined],
  ];
  for (const [text, command] of rows) {
    test(JSON.stringify(text), () => expect(telegramCommandOf(text)).toBe(command));
  }
});

describe("what the answers say", () => {
  test("/queues: agents, then each project apart, what holds, three that wait and how many more", () => {
    const read: QueuesRead = {
      projects: [
        {
          project: "operad",
          queues: [
            {
              name: "claude",
              places: 1,
              used: 1,
              workerNode: "mini",
              tasks: [task("a", true, 12), task("b", false, 9), task("c", false, 8), task("d", false, 7), task("e", false, 6)],
            },
            { name: "checks", places: 1, used: 0, tasks: [] },
          ],
        },
        { project: "atlas", queues: [{ name: "claude", places: 2, used: 0, tasks: [] }] },
      ],
      agents: [
        { name: "claude", used: 1 },
        { name: "pi", used: 0 },
      ],
      nodes: [{ name: "mini", online: false, lastSeenAt: NOW - 12 * MINUTE }],
    };
    const usage = [{ id: "claude", title: "Claude", windows: [{ label: "5h", leftPercent: 62 }], stale: false }];
    expect(queuesText(read, usage, NOW).split("\n")).toEqual([
      "/queues",
      "Claude 1 · 62% left",
      "pi 0",
      "",
      "operad",
      "claude 1/1 · mini: Last seen 12m ago",
      "- a Title a — Working, 12m",
      "- b Title b — waiting for a place, 9m",
      "- c Title c — waiting for a place, 8m",
      "- d Title d — waiting for a place, 7m",
      "1 more",
      "checks 0/1",
      "",
      "atlas",
      "claude 0/2",
    ]);
  });

  test("/queues: a task in two queues shows each command, and its own queue where it is not", () => {
    const checked = task("a", true, 4, { step: "check" });
    const read: QueuesRead = {
      projects: [
        {
          project: "operad",
          queues: [
            { name: "claude", places: 1, used: 1, tasks: [{ ...checked, checks: ["bun run lint"] }] },
            { name: "checks", places: 1, used: 1, tasks: [{ ...checked, checks: ["bun test"] }] },
          ],
        },
      ],
      agents: [],
      nodes: [],
    };
    expect(queuesText(read, [], NOW)).toContain("claude 1/1\n- a Title a — Running checks, 4m\n    bun run lint\nchecks 1/1\n- a Title a (Queue claude) — Running checks, 4m\n    bun test");
  });

  test("/queues: a full queue is waiting for a place, as the server's two codes for it are; another reason is said as it is", () => {
    const waits = [
      ["a", 'waiting for a place in queue "claude"'],
      ["b", 'queue "claude" is full'],
      ["c", 'queue "claude" has no agents'],
    ] as const;
    const tasks = waits.map(([id, reason]) => task(id, false, 4, { reason, reasonLine: taskReasonLine(reason) }));
    const read: QueuesRead = { projects: [{ project: "operad", queues: [{ name: "claude", places: 1, used: 1, tasks }] }], agents: [], nodes: [] };
    expect(queuesText(read, [], NOW).split("\n").slice(-3)).toEqual([
      "- a Title a — waiting for a place, 4m",
      "- b Title b — waiting for a place, 4m",
      '- c Title c — queue "claude" has no agents, 4m',
    ]);
  });

  test("/doctor: an agent that is off is not counted as ready; with none ready the line says what the server says", () => {
    const agent = (name: string, state: "ok" | "off") => ({ code: "agent", state, check: `agent ${name}`, agent: name, text: state === "ok" ? `/bin/${name}` : "not installed", line: "" });
    const said = (checks: readonly ReturnType<typeof agent>[]) => doctorText({ checks, checkedAt: NOW, ageMs: 0 }, NOW).split("\n").find((line) => line.startsWith("OK · Agents"));
    expect(said([agent("claude", "ok"), agent("codex", "off")])).toBe("OK · Agents: claude — 1 ready");
    expect(said([agent("claude", "off"), agent("codex", "off")])).toBe("OK · Agents: claude, codex — not installed");
  });

  test("/today: a question without a task is headed as the card heads it, never with a chat's id", () => {
    const project: TodayRead["projects"][number] = {
      project: "operad",
      working: 0,
      opened: 0,
      waiting: [
        { kind: "question", chat: "1761-made-up", question: { text: "Which port should it use?" } },
        { kind: "question", chat: "1762-made-up", question: { text: "Run a command\nrm -r build", details: [{ label: "Command", value: "rm -r build" }] } },
      ],
      waitingCount: 2,
      merged: [],
      mergedCount: 0,
      sentBack: [],
      sentBackCount: 0,
    };
    expect(todayText({ projects: [project] }).split("\n").slice(-2)).toEqual(["- Which port should it use? — asks a question", "- Run a command — asks a question"]);
  });

  test("/today: the counts and the lists that have something; a day with nothing says so", () => {
    const busy: TodayRead["projects"][number] = {
      project: "operad",
      working: 3,
      opened: 5,
      waiting: [
        { kind: "task", task: { id: "a", title: "A", reason: "waiting for you to accept the task" } },
        { kind: "question", chat: "b", task: { id: "b", title: "B" } },
      ],
      waitingCount: 2,
      merged: [{ id: "c", title: "C", endedAt: new Date(2026, 11, 22, 16, 42).getTime(), tookMs: 130 * MINUTE }],
      mergedCount: 1,
      sentBack: [{ id: "d", title: "D", times: 3 }],
      sentBackCount: 1,
    };
    const idle = { ...busy, project: "atlas", working: 0, opened: 0, waiting: [], waitingCount: 0, merged: [], mergedCount: 0, sentBack: [], sentBackCount: 0 };
    expect(todayText({ projects: [busy, idle] }).split("\n")).toEqual([
      "/today",
      "",
      "operad",
      "Working 3 · Opened today 5",
      "Waiting for you 2",
      "- a A — waiting for you to accept the task",
      "- b B — asks a question",
      "Merged today 1",
      "- c C — 16:42, 2h 10m",
      "Sent back most 1",
      "- d D — sent back 3 times",
      "",
      "atlas",
      "Working 0 · Opened today 0",
      "Nothing here",
    ]);
  });

  test("/doctor: the problems first, each with what to do, then what is well; a code not known says the server's line", () => {
    const check = (code: string, extra: Partial<DoctorCheck> = {}): DoctorCheck => ({ code, state: "ok", check: code, text: `${code} text`, line: `ok ${code}: ${code} text`, ...extra });
    const checks = [
      check("project", { state: "failed", problem: "no-folder", project: "harbor", path: "~/code/harbor" }),
      check("telegram", { state: "failed", problem: "token-refused", bot: "Assistant" }),
      check("new-thing", { state: "failed", line: "not ok new thing: broken" }),
      check("server", { version: "0.9.2", since: NOW - 76 * 60 * MINUTE }),
      check("store"),
      check("disk", { usedBytes: 12.4 * 1024 ** 3, freeBytes: 212 * 1024 ** 3, storeBytes: 48 * 1024 ** 2 }),
      check("another-thing"),
    ];
    expect(doctorText({ checks, checkedAt: NOW, ageMs: 0 }, NOW).split("\n")).toEqual([
      "/doctor — 3 problems",
      "",
      "Problem · Projects: The folder of harbor is missing",
      "    It was at ~/code/harbor. Put the folder back, or remove the project.",
      "Problem · Telegram: Telegram refuses the token of the bot Assistant",
      "    Paste a new token in Settings, Telegram.",
      "Problem · not ok new thing: broken",
      "",
      "OK · Server: 0.9.2, up 3d 4h",
      "OK · Database: No errors, 48 MB",
      "OK · Disk: 12.4 GB used by operad, 212 GB free",
      "ok another-thing: another-thing text",
    ]);
  });

  test("/usage: the tightest current window beside the command, every plan and window, old numbers and none", () => {
    const usage = [
      {
        id: "claude",
        title: "Claude Max 20x",
        plan: "Max 20x",
        windows: [
          { label: "5h", leftPercent: 60, resetsAt: NOW + 125 * MINUTE },
          { label: "7d", group: "Opus", leftPercent: 12 },
        ],
        stale: false,
      },
      { id: "codex", title: "Codex", windows: [{ label: "7d", leftPercent: 30, limited: true }], stale: false },
      { id: "agy", title: "Antigravity", windows: [{ label: "5h", leftPercent: 2 }], stale: true, error: "timed out", checkedAt: NOW - 12 * MINUTE },
      { id: "grok", title: "Grok", windows: [], stale: true, error: "grok is not logged in" },
      { id: "opencode-go", title: "OpenCode Go", windows: [], stale: false },
    ];
    expect(usageText(usage, NOW).split("\n")).toEqual([
      "/usage — Codex 7d limit reached",
      "",
      "Claude · Max 20x",
      "5h: 60% left · resets in 2h 5m",
      "7d, Opus: 12% left",
      "",
      "Codex",
      "7d: Limit reached",
      "",
      "Antigravity",
      "Not current, read 12m ago",
      "5h: 2% left",
      "",
      "Grok",
      "Not current: grok is not logged in",
      "",
      "OpenCode Go",
      "no numbers yet",
    ]);
    // Without the used up plan the old 2% still does not count.
    expect(usageText(usage.filter((row) => row.id !== "codex"), NOW).split("\n")[0]).toBe("/usage — Claude 7d, Opus 12% left");
    expect(usageText([], NOW)).toBe("/usage\n\nNothing here");
  });

  test("a long answer is cut between lines into messages Telegram takes", () => {
    expect(messagesOf("aaaa\nbbbb\ncccc", 9)).toEqual(["aaaa\nbbbb", "cccc"]);
    expect(messagesOf("abcdefghij\nk", 4)).toEqual(["abcd", "efgh", "ij\nk"]);
  });
});

describe("who is answered", () => {
  const sourceWorld = async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    const asked: string[] = [];
    const answer = (command: string): Promise<string> => {
      asked.push(command);
      return Promise.resolve(`/${command}\nanswered`);
    };
    return { w, api, asked, source: telegramSource(w, api, { answerCommand: answer }) };
  };

  test("the person's own chat is answered, and the command goes to no bot and is stored in no chat", async () => {
    const { w, api, asked, source } = await sourceWorld();
    api.updates = [update(100, 42, 42, "/queues"), update(101, 42, 42, "/usage")];
    await source.poll();
    expect(api.sent).toEqual([
      { chatId: 42, text: "/queues\nanswered" },
      { chatId: 42, text: "/usage\nanswered" },
    ]);
    expect(asked).toEqual(["queues", "usage"]);
    expect(await w.chats.get("bot-default")).toBeUndefined();
    await source.poll();
    expect(api.sent).toHaveLength(2);
    w.close();
  });

  test("a group and a person not listed get nothing", async () => {
    const { w, api, asked, source } = await sourceWorld();
    api.updates = [update(100, 42, -900, "/queues", "group"), update(101, 7, 7, "/doctor")];
    await source.poll();
    expect(asked).toEqual([]);
    expect(api.sent).toEqual([]);
    w.close();
  });

  test("a read that fails says so where the answer would stand", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    api.updates = [update(100, 42, 42, "/today")];
    await telegramSource(w, api, { answerCommand: () => Promise.reject(new Error("the store is away")) }).poll();
    expect(api.sent.map((message) => message.text)).toEqual(["/today\n\nthe store is away"]);
    w.close();
  });

  test("/queues takes the plans as they were last read, and /usage waits for them", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const waited: boolean[] = [];
    const answer = commandAnswers({
      queues: () => ({ served: [], store: w.store, agentNames: ["claude"] }),
      today: () => ({ served: [], store: w.store, chats: w.chats }),
      doctor: () => Promise.reject(new Error("not asked")),
      usage: (wait) => {
        waited.push(wait);
        return Promise.resolve([{ id: "claude", title: "Claude", windows: [], stale: false }]);
      },
      now: () => NOW,
    });
    // A plan not read yet has no share beside its agent, and /usage says it has no numbers yet.
    expect(await answer("queues")).toBe("/queues\nClaude 0\n\nNothing here");
    expect(await answer("usage")).toBe("/usage\n\nClaude\nno numbers yet");
    expect(waited).toEqual([false, true]);
    w.close();
  });

  test("/queues is told without what is left when that cannot be read", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const answer = commandAnswers({
      queues: () => ({ served: [], store: w.store, agentNames: ["claude"] }),
      today: () => ({ served: [], store: w.store, chats: w.chats }),
      doctor: () => Promise.reject(new Error("not asked")),
      usage: () => Promise.reject(new Error("no usage")),
      now: () => NOW,
    });
    expect(await answer("queues")).toBe("/queues\nClaude 0\n\nNothing here");
    expect(await answer("today")).toBe("/today\n\nNothing here");
    await expect(answer("usage")).rejects.toThrow("no usage");
    w.close();
  });
});
