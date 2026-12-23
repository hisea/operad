/** What a round starts from, one case a branch: no store, no chat and no agent. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultAccess, withAccessLevel, type AgentNode } from "../../src/agents/index.ts";
import { nodeSessionId } from "../../src/agents/session-place.ts";
import type { ChatMeta } from "../../src/chats/persistence.ts";
import {
  accessChosen,
  roundRequest,
  roundStart,
  type RoundGifts,
  type RoundGiven,
  type RoundStart,
} from "../../src/chats/round-start.ts";
import { cleanupTempRoots, tempRootSync } from "../support.ts";
import type { ChatMemoryKeeping, ChatMessage, ChatSessionTools } from "../../src/chats/types.ts";

afterAll(cleanupTempRoots);

const META: ChatMeta = { agent: "claude", folder: "/work", access: defaultAccess(), createdAt: 1, updatedAt: 1 };
const KEEPING: ChatMemoryKeeping = { again: () => "[AGAIN]", save: "SAVE", compactAt: 0.9 };
const TOOLS: ChatSessionTools = { operad: { command: "op", args: [], tools: [] }, end: () => undefined };
const PLAN = withAccessLevel(defaultAccess(), "plan");
const HISTORY = "[Earlier conversation in this chat, as background]";
const SEARCH = "can be read with the search_memory tool";

function person(id: string, more: Partial<ChatMessage> = {}): ChatMessage {
  return { id, role: "person", text: `says ${id}`, attachments: [], time: 1, seq: 1, ...more };
}

function agent(id: string, replyTo: string, more: Partial<ChatMessage> = {}): ChatMessage {
  return { id, role: "agent", text: `answers ${replyTo}`, attachments: [], replyTo: [replyTo], time: 1, seq: 1, ...more };
}

const EARLIER = [person("p1"), agent("a1", "p1", { sessionId: "s1" })];

function node(name: string): AgentNode {
  return {
    name,
    run: () => {
      throw new Error("nothing starts here");
    },
  };
}

/** A round answering `now`, after `EARLIER` unless a case says otherwise. */
function given(more: Partial<RoundGiven> = {}): RoundGiven {
  const pending = more.pending ?? [person("now")];
  return {
    meta: META,
    agent: "claude",
    access: defaultAccess(),
    messages: [...EARLIER, ...pending],
    ...more,
    pending,
  };
}

describe("the session a round goes on in", () => {
  const cases: readonly (readonly [string, Partial<RoundGiven>, Partial<RoundStart>])[] = [
    ["the one of the last reply", {}, { sessionId: "s1", replaces: false }],
    [
      "the last reply that names one, past one that does not",
      { messages: [...EARLIER, person("p2"), agent("a2", "p2", { failed: true })] },
      { sessionId: "s1" },
    ],
    ["the chat's own record when no reply names one", { messages: [], meta: { ...META, sessionId: "kept" } }, { sessionId: "kept" }],
    ["none for a first message, which replaces nothing", { messages: [] }, { sessionId: undefined, replaces: false, memory: "start" }],
    [
      "none when a message asks for a new one",
      { pending: [person("now"), person("anew", { newSession: true })] },
      { sessionId: undefined, replaces: true, startsFresh: true, memory: "start" },
    ],
    [
      "a request with no earlier session is a request all the same",
      { messages: [], pending: [person("anew", { newSession: true })] },
      { sessionId: undefined, replaces: false, startsFresh: true },
    ],
    [
      "none of another agent, by the record",
      { meta: { ...META, session: { agent: "codex", skills: [] } } },
      { sessionId: undefined, replaces: true, startsFresh: false, memory: "start" },
    ],
    [
      "none that read other skills",
      { meta: { ...META, session: { agent: "claude", skills: ["/a"] } }, settings: { skills: ["/b"] } },
      { sessionId: undefined, session: { agent: "claude", skills: ["/b"] } },
    ],
    [
      "one that read the same skills",
      { meta: { ...META, session: { agent: "claude", skills: ["/a"] } }, settings: { skills: ["/a"] } },
      { sessionId: "s1", session: { agent: "claude", skills: ["/a"] } },
    ],
    [
      "an old chat with no record read no skills, so given ones end its session",
      { settings: { skills: ["/a"] } },
      { sessionId: undefined, replaces: true },
    ],
    [
      "skills do not matter to an agent that takes none",
      {
        agent: "radian",
        meta: { ...META, agent: "radian", session: { agent: "radian", skills: [] } },
        settings: { skills: ["/a"] },
      },
      { sessionId: "s1" },
    ],
    ["none of this machine on a node", { node: node("linux") }, { sessionId: undefined, replaces: true }],
    [
      "none of a node on this machine",
      { messages: [person("p1"), agent("a1", "p1", { sessionId: nodeSessionId("linux", "s1") })] },
      { sessionId: undefined, replaces: true },
    ],
    [
      "one of the same node",
      { node: node("linux"), messages: [person("p1"), agent("a1", "p1", { sessionId: nodeSessionId("linux", "s1") })] },
      { sessionId: nodeSessionId("linux", "s1") },
    ],
    [
      "none where the agent cannot go on in one, and that is kept with the new one",
      { agent: "agy", meta: { ...META, agent: "agy" }, access: PLAN },
      { sessionId: undefined, replaces: true, session: { agent: "agy", skills: [], once: true } },
    ],
    [
      "none that was started where the agent cannot go on, at any level",
      { agent: "agy", meta: { ...META, agent: "agy", session: { agent: "agy", skills: [], once: true } } },
      { sessionId: undefined, session: { agent: "agy", skills: [] } },
    ],
  ];
  test.each(cases)("%s", (_name, more, expected) => {
    expect(roundStart(given(more))).toMatchObject(expected);
  });
});

describe("the memory, model and effort of a round", () => {
  const compacted = [person("p1"), agent("a1", "p1", { sessionId: "s1", compacted: true })];
  const cases: readonly (readonly [string, Partial<RoundGiven>, Partial<RoundStart>])[] = [
    ["a session that goes on gets no memory", { keeping: KEEPING }, { memory: undefined }],
    ["a compacted one gets it again", { keeping: KEEPING, messages: compacted }, { memory: "again" }],
    ["not in a chat that keeps none", { messages: compacted }, { memory: undefined }],
    [
      "not when a reply came after the compacted one",
      { keeping: KEEPING, messages: [...compacted, person("p2"), agent("a2", "p2", { sessionId: "s1" })] },
      { memory: undefined },
    ],
    ["the chat's model and the settings' effort", { meta: { ...META, model: "m" }, settings: { effort: "low" } }, { model: "m", effort: "low" }],
    [
      "what a person chose wins over both",
      { meta: { ...META, model: "m", chosen: { model: "n", effort: "high" } }, settings: { effort: "low" } },
      { model: "n", effort: "high" },
    ],
    ["neither when nothing names one", {}, { model: undefined, effort: undefined }],
    ["Save memory says the bot's save prompt", { keeping: KEEPING, pending: [person("now", { saveMemory: true })] }, { words: "SAVE" }],
    ["and its own words in a chat with no save prompt", { pending: [person("now", { saveMemory: true })] }, { words: "says now" }],
  ];
  test.each(cases)("%s", (_name, more, expected) => {
    expect(roundStart(given(more))).toMatchObject(expected);
  });
});

describe("the access a round runs at", () => {
  test("the chat's own profile when no level was chosen", () => {
    const profile = { ...defaultAccess(), readOnly: true };
    expect(accessChosen(profile, undefined)).toBe(profile);
  });

  test("a chosen level drops the read-only mark of the profile's own", () => {
    const access = accessChosen({ ...PLAN, readOnly: true }, "full");
    expect(access.level).toBe("full");
    expect("readOnly" in access).toBe(false);
  });
});

describe("the request of a round", () => {
  function request(more: Partial<RoundGiven>, gifts: RoundGifts = {}) {
    const all = given(more);
    return roundRequest(all, roundStart(all), gifts);
  }

  test("one with nothing given names only the folder, the words and the access", () => {
    expect(request({})).toEqual({ cwd: "/work", prompt: "says now", access: defaultAccess() });
    expect(Object.keys(request({})).sort()).toEqual(["access", "cwd", "prompt"]);
  });

  test("everything given is in it", () => {
    const linux = node("linux");
    const server = { name: "files", command: "f", args: [] };
    const all = request(
      { meta: { ...META, model: "m" }, settings: { effort: "low", skills: ["/a"] }, node: linux, keeping: KEEPING, messages: [] },
      { memory: "[MEMORY]", tools: TOOLS, mcp: { servers: [server], lines: [], secrets: [] } },
    );
    expect(all).toEqual({
      cwd: "/work",
      prompt: "[MEMORY]\n\nsays now",
      access: defaultAccess(),
      model: "m",
      effort: "low",
      node: linux,
      skills: ["/a"],
      operad: TOOLS.operad,
      mcpServers: [server],
      compact: { at: 0.9, flush: "SAVE" },
    });
  });

  test("a session that was compacted is told its skills again", () => {
    const compacted = [person("p1"), agent("a1", "p1", { sessionId: "s1", compacted: true })];
    const settings = { skills: ["/a"] };
    const session = { agent: "codex", skills: ["/a"] };
    const again = (messages: ChatMessage[]): boolean | undefined =>
      request({ agent: "codex", meta: { ...META, agent: "codex", session }, settings, keeping: KEEPING, messages }).skillsAgain;
    expect(again(compacted)).toBe(true);
    expect(again(EARLIER)).toBeUndefined();
  });

  test("an empty list of servers and an empty memory leave nothing behind", () => {
    const all = request({}, { memory: "", mcp: { servers: [], lines: ["off"], secrets: [] } });
    expect(all).toEqual({ cwd: "/work", prompt: "says now", access: defaultAccess() });
  });

  const typed = person("now", { text: "/sum 1 2" });
  const typedCases: readonly (readonly [string, "typed" | "plain" | "agent", boolean])[] = [
    ["a typed skill's text goes to the agent", "typed", true],
    ["not where skills cannot be typed", "plain", false],
    ["nor for a message that is not the person's own", "agent", false],
  ];
  test.each(typedCases)("%s, and the round's words stay as typed", (_name, kind, reaches) => {
    const folder = join(tempRootSync(), "sum");
    mkdirSync(folder);
    writeFileSync(join(folder, "SKILL.md"), "---\nname: sum\ndescription: Adds.\n---\n\nAdd the numbers.\n");
    const bot = { skills: [folder], typedSkills: true };
    const more: Partial<RoundGiven> =
      kind === "typed"
        ? { settings: bot, pending: [typed] }
        : kind === "plain"
          ? { settings: { skills: [folder] }, pending: [typed] }
          : { settings: bot, pending: [{ ...typed, role: "agent" }] };
    const all = given({ messages: [], ...more });
    const start = roundStart(all);
    expect(start.words).toBe("/sum 1 2");
    expect(roundRequest(all, start, {}).prompt.includes("Add the numbers.")).toBe(reaches);
    expect(start.textFor(all.pending[0] ?? typed).includes("Add the numbers.")).toBe(reaches);
  });

  const elsewhere = { meta: { ...META, session: { agent: "codex", skills: [] } } };
  const long = [person("p1", { text: "x".repeat(5_000) }), agent("a1", "p1", { sessionId: "s1" })];
  const cases: readonly (readonly [string, Partial<RoundGiven>, RoundGifts, readonly string[], readonly string[]])[] = [
    ["a session that goes on is told no history", {}, {}, [], [HISTORY]],
    ["one that takes another's place is", elsewhere, {}, [HISTORY, "says p1", "answers p1"], [SEARCH]],
    ["one that was asked for is not", { pending: [person("now", { newSession: true })] }, {}, [], [HISTORY]],
    ["what was left out names the search tool in a bot's chat", { ...elsewhere, keeping: KEEPING, messages: long }, { tools: TOOLS }, [HISTORY, SEARCH], []],
    ["not in a chat with tools that is no bot's", { ...elsewhere, messages: long }, { tools: TOOLS }, [HISTORY], [SEARCH]],
    ["nor in a bot's chat without tools", { ...elsewhere, keeping: KEEPING, messages: long }, {}, [HISTORY], [SEARCH]],
  ];
  test.each(cases)("%s", (_name, more, gifts, said, unsaid) => {
    const { prompt } = request(more, gifts);
    for (const part of said) expect(prompt).toContain(part);
    for (const part of unsaid) expect(prompt).not.toContain(part);
    expect(prompt.endsWith("says now")).toBe(true);
  });
});
