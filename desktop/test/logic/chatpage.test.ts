import { describe, expect, test } from "bun:test";
import { chatRows, chatTitle, draftToSend, formatTokens, formatTook, isDiagram, replyStats, speakerOf, svgSource, withSent } from "../../src/logic/chatpage";
import { applyEvent, chatView } from "../../src/logic/chatstate";
import { chat, message, question, task } from "../view/fake";

describe("the chat page's rows", () => {
  test("are newest first: open questions, ended ones, the reply being written, then the messages", () => {
    let view = chatView(chat({ questions: [question({ id: "q2", text: "Which port?" })] }));
    view = applyEvent(view, { id: "6", data: { type: "message", message: message({ id: "m2", from: "person", text: "Go on" }) } });
    view = applyEvent(view, { id: "7", data: { type: "question", question: question({ id: "q1" }) } });
    view = applyEvent(view, { id: "8", data: { type: "question-end", question: "q1", reason: "closed" } });
    view = applyEvent(view, { data: { type: "output", from: 0, text: "Reading" } });
    expect(chatRows(view).map((row) => row.key)).toEqual(["question:q2", "ended:q1", "output", "message:m2", "message:m1"]);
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
