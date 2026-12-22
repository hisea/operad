import { describe, expect, test } from "bun:test";
import {
  agentMark,
  chatFootKind,
  chatRows,
  chatTitle,
  draftToSend,
  foldLongText,
  formatMessageTime,
  formatTokens,
  formatTook,
  instructionMessages,
  isBadFinding,
  isDiagram,
  isFindings,
  orderFindings,
  parseFindings,
  replyStats,
  runBeginsAt,
  sameSenderRun,
  senderLabel,
  speakerKindOf,
  speakerOf,
  splitMessageBrief,
  svgSource,
  withOffered,
  withSent,
} from "../../src/logic/chatpage";
import type { Message } from "../../src/api/operad-api";
import { applyEvent, chatView, type ChatView } from "../../src/logic/chatstate";
import { chat, message, question, task } from "../fake";

describe("the row where a run of a step begins", () => {
  const rows = (...messages: readonly Message[]) => [...chatRows(chatView(chat({ messages: [...messages] })))].reverse();
  const asked = message({ id: "m1", from: "person", time: 100 });
  const built = message({ id: "m2", time: 200 });
  const failed = message({ id: "m3", from: "person", time: 300 });
  const more = message({ id: "m4", from: "person", time: 310 });
  const fixed = message({ id: "m5", time: 900 });
  const cases: readonly (readonly [name: string, rows: ReturnType<typeof rows>, start: number, at: number])[] = [
    ["its first message, when it began before it", rows(asked, built, failed, more, fixed), 290, 2],
    ["the messages it answers, when it waited for a place after they came", rows(asked, built, failed, more, fixed), 600, 2],
    ["the messages it answers, before its reply is there", rows(asked, built, failed, more), 600, 2],
    ["the first message of all", rows(asked, built), 150, 0],
    ["nothing, after the last reply", rows(asked, built), 600, -1],
    ["nothing, in an empty chat", rows(), 600, -1],
  ];
  for (const [name, list, start, at] of cases) {
    test(name, () => {
      expect(runBeginsAt(list, start)).toBe(at);
    });
  }
});

describe("the chat page's rows", () => {
  test("are newest first: ended questions, the reply being written, then the messages (open questions dock at the foot)", () => {
    let view = chatView(chat({ questions: [question({ id: "q2", text: "Which port?" })] }));
    view = applyEvent(view, { id: "6", data: { type: "message", message: message({ id: "m2", from: "person", text: "Go on" }) } });
    view = applyEvent(view, { id: "7", data: { type: "question", question: question({ id: "q1" }) } });
    view = applyEvent(view, { id: "8", data: { type: "question-end", question: "q1", reason: "closed" } });
    view = applyEvent(view, { data: { type: "output", from: 0, text: "Reading" } });
    expect(chatRows(view).map((row) => row.key)).toEqual(["ended:q1", "output", "message:m2", "message:m1"]);
    expect(chatFootKind(view)).toBe("question");
    expect(chatFootKind(chatView(chat()))).toBe("message");
  });

  test("keep a question that ended where it was asked: after the message before it, live and as the chat is read again", () => {
    const send = (id: string, from: "person" | "agent"): { readonly id: string; readonly data: { readonly type: "message"; readonly message: Message } } => ({ id: `e-${id}`, data: { type: "message", message: message({ id, from, text: id }) } });
    let view: ChatView = chatView(chat({ messages: [message({ id: "m1", from: "person" })] }));
    view = applyEvent(view, { id: "a", data: { type: "question", question: question({ id: "q1", after: "m1" }) } });
    // Open: nothing in the rows, the card docks at the foot; messages that come go above it.
    expect(chatRows(view).map((row) => row.key)).toEqual(["message:m1"]);
    view = applyEvent(view, send("m2", "person"));
    expect(chatRows(view).map((row) => row.key)).toEqual(["message:m2", "message:m1"]);
    expect(chatFootKind(view)).toBe("question");
    view = applyEvent(view, { id: "b", data: { type: "question-end", question: "q1", reason: "answered" } });
    view = applyEvent(view, send("m3", "agent"));
    view = applyEvent(view, send("m4", "person"));
    view = applyEvent(view, send("m5", "agent"));
    const live = chatRows(view).map((row) => row.key);
    expect(live).toEqual(["message:m5", "message:m4", "message:m3", "message:m2", "ended:q1", "message:m1"]);
    // Read again from the server: the same places.
    const again = chatView(
      chat({
        messages: view.messages,
        answered: [{ id: "q1", text: "Which database?", answer: { text: "SQLite" }, after: "m1", answeredAt: 5 }],
      }),
    );
    expect(chatRows(again).map((row) => row.key)).toEqual(live);
    // A question asked before any message stays above the first.
    const first = chatView(chat({ answered: [{ id: "q0", text: "First?", answer: { text: "yes" }, after: "", answeredAt: 1 }] }));
    expect(chatRows(first).map((row) => row.key)).toEqual(["message:m1", "ended:q0"]);
  });

  test("keep a question the agent closed where it was asked, with the line for a question no longer open, when the chat is read again", () => {
    const view = chatView(
      chat({
        messages: [message({ id: "m1", from: "person" }), message({ id: "m2", from: "agent" }), message({ id: "m3", from: "person" })],
        answered: [{ id: "q1", text: "Port?", answer: { text: "80" }, after: "m1", answeredAt: 5 }],
        closed: [{ id: "q2", text: "Keep it?", after: "m2", closedAt: 6 }],
      }),
    );
    expect(chatRows(view).map((row) => row.key)).toEqual(["message:m3", "ended:q2", "message:m2", "ended:q1", "message:m1"]);
    expect(view.ended.map((one) => one.reason)).toEqual(["answered", "closed"]);
  });

  test("have a reply row for steps alone, before any words, with the steps in its pieces", () => {
    let view = applyEvent(chatView(chat()), { data: { type: "item", index: 0, at: 0, item: { kind: "tool", name: "read_file", summary: "a.ts", result: "ok" } } });
    expect(chatRows(view).map((row) => row.key)).toEqual(["output", "message:m1"]);
    view = applyEvent(view, { data: { type: "item", index: 1, at: 0, item: { kind: "tool", name: "read_file", summary: "b.ts", result: "ok" } } });
    const row = chatRows(view)[0];
    expect(row?.kind === "output" && row.pieces.map((piece) => piece.kind === "run" && piece.run.steps)).toEqual([2]);
    expect(row?.kind === "output" && row.index).toBe(1);
  });

  test("place each message by its index in the chat", () => {
    const view = chatView(chat());
    expect(chatRows(view).map((row) => row.kind === "message" && row.index)).toEqual([0]);
  });

  test("have no reply row once the agent's message came", () => {
    let view = applyEvent(chatView(chat()), { data: { type: "output", from: 0, text: "Rea" } });
    view = applyEvent(view, { id: "6", data: { type: "message", message: message({ id: "m2", text: "Read." }) } });
    expect(chatRows(view).map((row) => row.key)).toEqual(["message:m2", "message:m1"]);
  });
});

describe("the chat page", () => {
  test("is titled by the task, else by the bot or project", () => {
    expect(chatTitle(chatView(chat({ task: task({ title: "Fix the login page" }) })))).toBe("Fix the login page");
    expect(chatTitle(chatView(chat({ kind: "bot", owner: "scout" })))).toBe("Bot · scout");
    expect(chatTitle(chatView(chat({ kind: "bot", owner: "bot-3f9a2c" })), "写作助手")).toBe("Bot · 写作助手");
    expect(chatTitle(chatView(chat({ kind: "project", owner: "alpha" })))).toBe("Project · alpha");
  });

  test("names who said each message", () => {
    const view = chatView(chat({ agent: "claude" }));
    expect(speakerOf(message({ from: "person" }), view)).toBe("You");
    expect(speakerOf(message({ from: "agent" }), view)).toBe("claude");
    const { agent, ...anonymous } = chat();
    expect(agent).toBe("claude");
    expect(speakerOf(message({ from: "agent" }), chatView(anonymous))).toBe("Agent");
    expect(speakerOf(message({ from: "note" }), view)).toBe("");
  });

  test("adds the reply it sent once, even when the stream brought it first", () => {
    const view = chatView(chat());
    const sent = message({ id: "m-sent", from: "person", text: "Use the new form" });
    const once = withSent(view, sent);
    expect(once.messages.map((item) => item.id)).toEqual(["m1", "m-sent"]);
    expect(withSent(once, sent)).toBe(once);
    const streamed = applyEvent(once, { id: "6", data: { type: "message", message: sent } });
    expect(streamed.messages.map((item) => item.id)).toEqual(["m1", "m-sent"]);
  });

  test("sends a draft only when there is text and no input method is composing", () => {
    expect(draftToSend("  你好 ", false)).toBe("你好");
    expect(draftToSend("你好", true)).toBeUndefined();
    expect(draftToSend("   ", false)).toBeUndefined();
  });

  test("draws mermaid code blocks as diagrams", () => {
    expect(isDiagram({ language: "mermaid" })).toBe(true);
    expect(isDiagram({ language: "Mermaid" })).toBe(true);
    expect(isDiagram({ language: "ts" })).toBe(false);
    expect(isDiagram({})).toBe(false);
    expect(svgSource("<svg a='1'/>")).toBe("data:image/svg+xml,%3Csvg%20a%3D'1'%2F%3E");
  });
});

describe("the line under an agent's reply", () => {
  test("says how long it took in seconds, minutes and hours", () => {
    expect(formatTook(400)).toBe("<1s");
    expect(formatTook(45_000)).toBe("45s");
    expect(formatTook(59_600)).toBe("1m");
    expect(formatTook(228_000)).toBe("3m 48s");
    expect(formatTook(300_000)).toBe("5m");
    expect(formatTook(3_900_000)).toBe("1h 5m");
    expect(formatTook(7_200_000)).toBe("2h");
  });

  test("says the tokens: whole under 1k, then k, then M", () => {
    expect(formatTokens(1)).toBe("1 token");
    expect(formatTokens(842)).toBe("842 tokens");
    expect(formatTokens(1_500)).toBe("1.5k tokens");
    expect(formatTokens(86_000)).toBe("86k tokens");
    expect(formatTokens(999_600)).toBe("1M tokens");
    expect(formatTokens(1_240_000)).toBe("1.2M tokens");
  });

  test("joins the two as \"3m 48s · 86k tokens\" and shows each half only when known", () => {
    expect(replyStats({ from: "agent", tookMs: 228_000, tokens: 86_000 })).toBe("3m 48s · 86k tokens");
    expect(replyStats({ from: "agent", tookMs: 228_000 })).toBe("3m 48s");
    expect(replyStats({ from: "agent", tokens: 86_000 })).toBe("86k tokens");
    expect(replyStats({ from: "agent" })).toBeUndefined();
    expect(replyStats({ from: "person", tookMs: 1_000, tokens: 5 })).toBeUndefined();
  });
});

describe("the transcript helpers", () => {
  test("orders stored review findings critical, major, minor, nit, keeping their fields", () => {
    const ordered = orderFindings([
      { severity: "minor", file: "a.ts", line: 10, summary: "m", fix: "fm" },
      { severity: "critical", file: "b.ts", line: 2, summary: "c", fix: "fc" },
      { severity: "nit", file: "c.ts", line: 3, summary: "n", fix: "fn" },
      { severity: "major", file: "d.ts", line: 4, summary: "M", fix: "fM" },
    ]);
    expect(ordered.map((finding) => finding.severity)).toEqual(["critical", "major", "minor", "nit"]);
    expect(ordered[0]).toEqual({ severity: "critical", file: "b.ts", line: 2, summary: "c", fix: "fc" });
  });

  test("parses a findings block and orders critical, major, minor, nit", () => {
    expect(isFindings({ language: "findings" })).toBe(true);
    expect(isFindings({ language: "FINDINGS" })).toBe(true);
    expect(isFindings({ language: "json" })).toBe(false);
    const json = JSON.stringify([
      { severity: "minor", file: "a.ts", line: 10, summary: "m", fix: "fm" },
      { severity: "critical", file: "b.ts", line: 2, summary: "c", fix: "fc" },
      { severity: "nit", file: "c.ts", line: 3, summary: "n", fix: "fn" },
      { severity: "major", file: "d.ts", line: 4, summary: "M", fix: "fM" },
    ]);
    const findings = parseFindings(json);
    expect(findings?.map((f) => f.severity)).toEqual(["critical", "major", "minor", "nit"]);
    expect(findings?.map((f) => isBadFinding(f))).toEqual([true, true, false, false]);
    expect(parseFindings("[]")).toEqual([]);
    expect(parseFindings("not json")).toBeUndefined();
    expect(parseFindings(JSON.stringify([{ severity: "bogus", file: "a", line: 1, summary: "s", fix: "f" }]))).toBeUndefined();
  });

  test("distinguishes person, session, server and agent senders and groups agent runs within 5 minutes", () => {
    const view = chatView(chat({ agent: "pi", task: task({ owner: { type: "project", id: "p1" } }) }));
    expect(senderLabel(message({ from: "person" }), view, "operad")).toBeUndefined();
    expect(senderLabel(message({ from: "person", sender: { type: "server" } }), view, "operad")).toBe("operad");
    expect(senderLabel(message({ from: "person", sender: { type: "session", id: "s1" } }), view, "operad")).toBe("operad");
    expect(senderLabel(message({ from: "agent" }), view, "operad")).toBe("pi");

    const a = message({ id: "m1", from: "agent", time: 100_000 });
    const b = message({ id: "m2", from: "agent", time: 100_000 + 4 * 60_000 });
    const c = message({ id: "m3", from: "agent", time: 100_000 + 10 * 60_000 });
    const p = message({ id: "m4", from: "person", time: 100_000 + 10_000 });
    expect(sameSenderRun(a, b)).toBe(true);
    expect(sameSenderRun(a, c)).toBe(false);
    expect(sameSenderRun(p, b)).toBe(false);
  });

  test("folds messages to the agent longer than six lines", () => {
    expect(foldLongText("one\ntwo\nthree\nfour\nfive\nsix")).toEqual({
      foldable: false,
      preview: "one\ntwo\nthree\nfour\nfive\nsix",
    });
    expect(foldLongText("1\n2\n3\n4\n5\n6\n7")).toEqual({
      foldable: true,
      preview: "1\n2\n3\n4\n5\n6…",
    });
  });

  test("splits the server's embedded brief out of the first task message and keeps merged instructions", () => {
    const detail = { brief: ".operad/brief/work.md", instructions: ["Fix the sidebar"] };
    expect(
      splitMessageBrief(
        message({
          text: "Fix the sidebar\n\n---\n\n# Work brief\n\nNever skip tests.",
          added: "Commit your changes before finishing.",
        }),
        { isFirst: true, detail },
      ),
    ).toEqual({
      text: "Fix the sidebar",
      brief: "# Work brief\n\nNever skip tests.\n\n---\n\nCommit your changes before finishing.",
      briefFile: ".operad/brief/work.md",
    });

    // Multiple instructions merged before the first run stay in the opener's text, not the brief.
    expect(
      splitMessageBrief(
        message({
          text: "First note\n\n---\n\n# Work brief\n\nRules here.\n\n---\n\nSecond note",
        }),
        { isFirst: true, detail: { brief: ".operad/brief/work.md", instructions: ["First note", "Second note"] } },
      ),
    ).toEqual({
      text: "First note\n\n---\n\nSecond note",
      brief: "# Work brief\n\nRules here.",
      briefFile: ".operad/brief/work.md",
    });

    // Follow-up message with server-appended text folds `added` without claiming the task's brief file.
    expect(
      splitMessageBrief(
        message({ text: "Try again", added: "The previous check failed." }),
        { isFirst: false, detail },
      ),
    ).toEqual({
      text: "Try again",
      brief: "The previous check failed.",
    });

    // A message with its own horizontal rule and no brief is never falsely split once detail says there is no brief.
    expect(
      splitMessageBrief(
        message({ text: "Part one\n\n---\n\nPart two" }),
        { isFirst: true, isTask: true, detail: { instructions: ["Part one\n\n---\n\nPart two"] } },
      ),
    ).toEqual({
      text: "Part one\n\n---\n\nPart two",
    });

    // Before readTask answers (or after it fails), the embedded brief is still folded on a task's first message.
    expect(
      splitMessageBrief(
        message({
          text: "Fix the sidebar\n\n---\n\n# Work brief\n\nNever skip tests.",
          added: "Commit your changes before finishing.",
        }),
        { isFirst: true, isTask: true },
      ),
    ).toEqual({
      text: "Fix the sidebar",
      brief: "# Work brief\n\nNever skip tests.\n\n---\n\nCommit your changes before finishing.",
    });
  });

  test("takes the uppercase first letter of an agent's name for its round mark", () => {
    expect(agentMark("claude")).toBe("C");
    expect(agentMark("pi")).toBe("P");
    expect(agentMark("  codex")).toBe("C");
    expect(agentMark("")).toBe("");
    expect(agentMark("🤖bot")).toBe("🤖");
  });

  test("formats a message's local time as 24-hour zero-padded HH:MM", () => {
    expect(formatMessageTime(new Date(2026, 11, 18, 0, 0).getTime())).toBe("00:00");
    expect(formatMessageTime(new Date(2026, 11, 18, 9, 5).getTime())).toBe("09:05");
    expect(formatMessageTime(new Date(2026, 11, 18, 14, 30).getTime())).toBe("14:30");
    expect(formatMessageTime(new Date(2026, 11, 18, 23, 59).getTime())).toBe("23:59");
  });
});

test("a message the agent has not taken is after the chat's own, and is not there twice when it is taken", () => {
  const sent = message({ id: "t/1", from: "person", text: "Also this" });
  const first = message({ id: "m1", from: "person" });
  const offered = task({ offered: [sent] });
  expect(withOffered({ messages: [first], task: offered }).map(({ id }) => id)).toEqual(["m1", "t/1"]);
  expect(withOffered({ messages: [first, sent], task: offered }).map(({ id }) => id)).toEqual(["m1", "t/1"]);
  expect(withOffered({ messages: [first], task: task() }).map(({ id }) => id)).toEqual(["m1"]);
});

describe("a queued task's instructions as the chat will show them", () => {
  const detail = { instructions: ["do it"], createdAt: 5 };
  const view = { owner: "p1", kind: "task" } as unknown as ChatView;

  test("each carries its sender, its added text and its time as the server gave them", () => {
    const messages = instructionMessages({
      ...detail,
      instructionMessages: [
        { from: "person", text: "do it\n\n---\n\nbrief", added: "commit", sender: { type: "session", id: "lead" }, time: 9 },
        { from: "person", text: "and this", time: 10 },
      ],
    });
    expect(messages).toEqual([
      { id: "instruction:0", from: "person", text: "do it\n\n---\n\nbrief", added: "commit", sender: { type: "session", id: "lead" }, attachments: [], time: 9 },
      { id: "instruction:1", from: "person", text: "and this", attachments: [], time: 10 },
    ]);
    expect(speakerKindOf(messages[0] as Message)).toBe("session");
    expect(speakerKindOf(messages[1] as Message)).toBe("person");
  });

  test("an older server does not say who wrote them: a session message without a name, never the person's", () => {
    const [message] = instructionMessages(detail);
    expect(message).toMatchObject({ id: "instruction:0", from: "person", text: "do it", time: 5 });
    expect(speakerKindOf(message as Message)).toBe("session");
    expect(senderLabel(message as Message, view, "Alpha")).toBeUndefined();
    // A session that is known keeps its name.
    expect(senderLabel({ ...(message as Message), sender: { type: "session", id: "lead" } }, view, "Alpha")).toBe("Alpha");
  });
});
