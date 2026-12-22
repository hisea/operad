/**
 * What a round starts from, decided from the stored chat and what its owner
 * gives it. Plain functions: nothing here reads or writes the store, takes a
 * place or starts an agent; the text of a typed skill is read from its folder.
 */

import {
  agentCapabilities,
  agentGoesOn,
  sessionIsOn,
  withAccessLevel,
  type AccessLevel,
  type AccessProfile,
  type AgentNode,
  type AgentStartRequest,
} from "../agents/index.ts";
import { compactedLast } from "./context.ts";
import { earlierConversation } from "./history.ts";
import type { ChatMeta, SessionStart } from "./persistence.ts";
import { isPersonsOwn, typedSkillText, type TypedMessage } from "./typed-skill.ts";
import type { ChatAgentSettings, ChatMcp, ChatMemoryKeeping, ChatMessage, ChatSessionTools } from "./types.ts";

/** The prompt for a set of messages: each in its own block, with its files. */
export function promptFor(
  messages: readonly ChatMessage[],
  savePrompt?: string | undefined,
  textFor: (message: TypedMessage) => string = (message) => message.text,
): string {
  const parts = messages.map((message) => {
    // A person's "Save memory" gives the agent the bot's save prompt, not the words on the button.
    if (message.saveMemory === true && savePrompt !== undefined) return savePrompt;
    const fileLines = message.attachments.map(
      (file) => `- ${file.path} (${file.name}, ${file.type}, ${file.size} B)`,
    );
    const body = [
      textFor(message),
      fileLines.length === 0 ? "" : `Attached files:\n${fileLines.join("\n")}`,
    ]
      .filter((part) => part.length > 0)
      .join("\n\n");
    if (message.appended === undefined || message.appended.length === 0) return body;
    return body.length === 0 ? message.appended : `${body}\n\n---\n\n${message.appended}`;
  });
  return parts.filter((part) => part.length > 0).join("\n\n---\n\n");
}

/**
 * Whether a person wrote one of the messages, in an app or in Telegram, with
 * Save memory too. An old message names no sender: it was the person's.
 */
export function personWrote(messages: readonly ChatMessage[]): boolean {
  return messages.some(
    (message) => message.role === "person" && (message.sender === undefined || message.sender.type === "person"),
  );
}

/** The agent a chat's next round runs: the one chosen for the chat, else its owner's. */
export function agentOfChat(meta: ChatMeta): string {
  return meta.chosen?.agent ?? meta.agent;
}

/** A chat's access at the level a person chose for it, built from its own profile; the profile as it is when none is chosen. */
export function accessChosen(profile: AccessProfile, level: AccessLevel | undefined): AccessProfile {
  if (level === undefined) return profile;
  // The plan level made the profile read only; another level does not keep that.
  const copy: { [key: string]: unknown } = { ...profile };
  delete copy["readOnly"];
  return withAccessLevel(copy as unknown as AccessProfile, level);
}

/**
 * What the chat's latest session was started with. A chat stored before this
 * was kept had its agent as it is stored and no skills, since none were sent.
 */
export function sessionStartOf(meta: ChatMeta, mayHaveSession: boolean): SessionStart | undefined {
  if (meta.session !== undefined) return meta.session;
  return meta.sessionId === undefined && !mayHaveSession ? undefined : { agent: agentOfChat(meta), skills: [] };
}

/**
 * Whether the session the chat last started can go on with this agent and
 * these skills. An agent that takes no skills reads none, so they never end a
 * session; a chat with no record of its session's start is taken as fitting.
 * One started where its agent cannot go on never does, at any level: it keeps
 * what it was opened with.
 */
function sessionFits(start: SessionStart | undefined, agent: string, skills: readonly string[]): boolean {
  if (start === undefined) return true;
  if (start.agent !== agent || start.once === true) return false;
  if (!agentCapabilities(agent).skills) return true;
  return JSON.stringify(start.skills) === JSON.stringify(skills);
}

function currentSessionId(meta: ChatMeta, messages: readonly ChatMessage[]): string | undefined {
  const last = messages.findLast((message) => message.role === "agent" && message.sessionId !== undefined);
  return last?.sessionId ?? meta.sessionId;
}

/** What a round's start is decided from. */
export interface RoundGiven {
  readonly meta: ChatMeta;
  /** The name of the agent that runs it. */
  readonly agent: string;
  /** The access in force, a person's choice included. */
  readonly access: AccessProfile;
  /** The chat's messages, and those of them this round answers. */
  readonly messages: readonly ChatMessage[];
  readonly pending: readonly ChatMessage[];
  readonly settings?: ChatAgentSettings | undefined;
  readonly node?: AgentNode | undefined;
  readonly keeping?: ChatMemoryKeeping | undefined;
}

/** What a round starts from. */
export interface RoundStart {
  /** The session to go on in; undefined starts a new one. */
  readonly sessionId: string | undefined;
  /** The new session takes the place of an earlier one. */
  readonly replaces: boolean;
  /** A message asks for a new session, so a waiting request for one is used up. */
  readonly startsFresh: boolean;
  /** What the chat keeps of how this session was started. */
  readonly session: SessionStart;
  /** What the messages of the round say, as they are in the chat; the memory they name is found in it, not in a skill's text. */
  readonly words: string;
  /** The text of a message as the agent is given it: a typed skill's text comes before the person's words. */
  readonly textFor: (message: TypedMessage) => string;
  /** The bot's memory it is given: as a new session starts with it, again after a compaction, or none. */
  readonly memory: "start" | "again" | undefined;
  readonly model: string | undefined;
  readonly effort: string | undefined;
}

/** A new session starts with the bot's memory; a session whose context was compacted gets L0 and L1 again. */
function memoryOf(
  sessionId: string | undefined,
  messages: readonly ChatMessage[],
  keepsMemory: boolean,
): RoundStart["memory"] {
  if (sessionId === undefined) return "start";
  return keepsMemory && compactedLast(messages, sessionId) ? "again" : undefined;
}

/** How the agent is given a message: what the person typed stays in the chat, the agent may be given a skill's text before it. */
function textForOf(typedSkills: boolean, skills: readonly string[], agent: string): RoundStart["textFor"] {
  return (message) =>
    typedSkills && isPersonsOwn(message) ? typedSkillText(message.text, skills, agent) : message.text;
}

/** Decides what a round starts from. */
export function roundStart(given: RoundGiven): RoundStart {
  const { meta, agent, messages, keeping } = given;
  const skills = [...(given.settings?.skills ?? [])];
  const goesOn = agentGoesOn(agent, given.access);
  const asked = given.pending.some((message) => message.newSession === true);
  const earlier = currentSessionId(meta, messages);
  // A session of another agent cannot be resumed, nor one that read other skills when it started, nor one on another machine,
  // nor at a level where the agent cannot go on in one.
  const fits =
    earlier !== undefined &&
    goesOn &&
    sessionIsOn(earlier, given.node?.name) &&
    sessionFits(sessionStartOf(meta, true), agent, skills);
  const sessionId = fits && !asked ? earlier : undefined;
  return {
    sessionId,
    replaces: sessionId === undefined && earlier !== undefined,
    startsFresh: asked,
    session: { agent, skills, ...(goesOn ? {} : { once: true }) },
    words: promptFor(given.pending, keeping?.save),
    textFor: textForOf(given.settings?.typedSkills === true, skills, agent),
    memory: memoryOf(sessionId, messages, keeping !== undefined),
    // The owner's model and effort are those of its agent: another agent starts with its own.
    model: meta.chosen?.model ?? (agent === meta.agent ? meta.model : undefined),
    effort: meta.chosen?.effort ?? (agent === meta.agent ? given.settings?.effort : undefined),
  };
}

/** What the chat's owner gives the round's session, once it is known how it starts. */
export interface RoundGifts {
  /** The text of the memory that `RoundStart.memory` names. */
  readonly memory?: string | undefined;
  readonly tools?: ChatSessionTools | undefined;
  readonly mcp?: ChatMcp | undefined;
}

/** The request a round's session is started or resumed with. */
export function roundRequest(given: RoundGiven, start: RoundStart, gifts: RoundGifts): AgentStartRequest {
  const { keeping, node } = given;
  const { model, effort } = start;
  const { tools, mcp } = gifts;
  const { skills } = start.session;
  // Only a bot's own chats have the search tool.
  const searchTool = tools !== undefined && keeping !== undefined ? "search_memory" : undefined;
  // A new session that takes the place of an earlier one, not asked for, is told what was just said.
  const history = start.replaces ? earlierConversation(given.messages, given.pending, searchTool) : undefined;
  const words = promptFor(given.pending, keeping?.save, start.textFor);
  return {
    cwd: given.meta.folder,
    prompt: [gifts.memory, history, words].filter((part) => part !== undefined && part.length > 0).join("\n\n"),
    access: given.access,
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(node === undefined ? {} : { node }),
    ...(skills.length === 0 ? {} : { skills }),
    ...(tools === undefined ? {} : { operad: tools.operad }),
    ...(mcp === undefined || mcp.servers.length === 0 ? {} : { mcpServers: mcp.servers }),
    ...(keeping === undefined ? {} : { compact: { at: keeping.compactAt, flush: keeping.save } }),
  };
}
