/**
 * A skill typed as `/<name> <request>` in the message field of a bot's chat:
 * whose message may do that, and what the agent is given for it. The chat keeps
 * the line as typed.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentCapabilities } from "../agents/capabilities.ts";
import { readGivenSkills, skillBarsModel, skillBody } from "../agents/worker/skills.ts";
import type { ChatMessage } from "./types.ts";

/** The names of the message field's own commands: a skill of the same name is not typed. */
export const FIELD_COMMANDS: readonly string[] = ["model", "effort", "new", "reflect"];

/** What of a message says whose it is, and its words. */
export type TypedMessage = Pick<ChatMessage, "role" | "text" | "sender" | "saveMemory">;

/** A message of the person's own: sent in an app, or in Telegram by the person of the private chat; never "Save memory". */
export function isPersonsOwn(message: TypedMessage): boolean {
  if (message.role !== "person" || message.saveMemory === true) return false;
  const sender = message.sender;
  if (sender === undefined) return true;
  if (sender.type !== "person") return false;
  if (sender.telegram === undefined) return true;
  return sender.telegram.from !== undefined && sender.telegram.from === sender.telegram.chat;
}

/**
 * The text the agent is given for a message of the person's, with the skill
 * folders its session has. A line that does not start with the name of one of
 * them, and a line the agent reads by itself, stay as typed. Otherwise the
 * skill's `SKILL.md` body comes before the rest of the line.
 */
export function typedSkillText(text: string, folders: readonly string[], agent: string): string {
  const typed = /^\/([a-z0-9][a-z0-9-]*)(?:\s+|$)/.exec(text);
  const capabilities = agentCapabilities(agent);
  if (typed === null || !capabilities.skills || FIELD_COMMANDS.includes(typed[1] ?? "")) return text;
  const skill = readGivenSkills(folders).skills.find((one) => one.name === typed[1]);
  if (skill === undefined) return text;
  const file = join(skill.path, "SKILL.md");
  let content: string;
  try {
    content = readFileSync(file, "utf8");
  } catch {
    return text;
  }
  // claude starts a skill named this way by itself, unless the skill bars its model from starting it.
  if (capabilities.slashSkills && !skillBarsModel(content)) return text;
  const rest = text.slice(typed[0].length).trim();
  return [`The skill "${skill.name}" (SKILL.md at ${file}) follows.`, skillBody(content), rest].filter((part) => part.length > 0).join("\n\n");
}
