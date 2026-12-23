/**
 * The skill directories a session is given. Every agent reads the same
 * `SKILL.md` format, so the name is read here the same way for each: a skill
 * without a readable file or a name is skipped.
 *
 * An agent that cannot load skill folders itself (codex, grok, agy) gets a short
 * list of them at the start of its prompt instead (`sessionPrompt`): name,
 * description and the path of each `SKILL.md`, never its body.
 */

import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** One skill directory that may be given to an agent. */
export interface GivenSkill {
  /** The absolute directory with the `SKILL.md`. */
  readonly path: string;
  /** The skill's name, from the file's frontmatter. */
  readonly name: string;
}

/** A given directory that is not a skill, and why. */
export interface SkippedSkill {
  readonly path: string;
  readonly reason: string;
}

export interface GivenSkills {
  readonly skills: readonly GivenSkill[];
  readonly skipped: readonly SkippedSkill[];
}

/** A name the Agent Skills format allows and a file name can hold. */
const SKILL_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** A one-line frontmatter value, with its quotes and an inline comment read. */
function inlineValue(raw: string): string | undefined {
  let value = raw.trim();
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    const close = value.lastIndexOf(quote);
    const rest = close > 0 ? value.slice(close + 1).trim() : "";
    if (close > 0 && (rest.length === 0 || rest.startsWith("#"))) {
      value = value.slice(1, close);
      return value.length === 0 ? undefined : value;
    }
  }
  const comment = value.search(/\s#/);
  if (comment !== -1) value = value.slice(0, comment).trimEnd();
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1);
  }
  return value.length === 0 ? undefined : value;
}

/** A block scalar's lines, ended by the frontmatter's closing `---` or an unindented line. */
function blockLines(lines: readonly string[], index: number): string[] {
  const parts: string[] = [];
  for (let next = index + 1; next < lines.length; next += 1) {
    const entry = lines[next] ?? "";
    if (entry.trim() === "---") break;
    if (entry.trim().length === 0) {
      parts.push("");
      continue;
    }
    if (!/^\s/.test(entry)) break;
    parts.push(entry.trim());
  }
  while (parts.at(-1) === "") parts.pop();
  while (parts[0] === "") parts.shift();
  return parts;
}

/** A block scalar as one value: `|` keeps its lines, `>` folds them. */
function blockValue(parts: readonly string[], indicator: string): string | undefined {
  let value: string;
  if (indicator.startsWith("|")) {
    value = parts.join("\n").trim();
  } else {
    const folded: string[] = [];
    let paragraph: string[] = [];
    for (const part of parts) {
      if (part.length === 0) {
        if (paragraph.length > 0) folded.push(paragraph.join(" "));
        paragraph = [];
      } else {
        paragraph.push(part);
      }
    }
    if (paragraph.length > 0) folded.push(paragraph.join(" "));
    value = folded.join("\n").trim();
  }
  return value.length === 0 ? undefined : value;
}

/** One field of a `SKILL.md` frontmatter, or undefined when it has none. */
function frontmatterValue(content: string, key: string): string | undefined {
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return undefined;
  const pattern = new RegExp(`^${key}\\s*:\\s*(.*)$`);
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "---") return undefined;
    const match = pattern.exec(line);
    if (match === null) continue;
    const raw = (match[1] ?? "").trim();
    const block = /^([>|][+-]?)(?:\s+#.*)?$/.exec(raw);
    if (block !== null) return blockValue(blockLines(lines, index), block[1] ?? "");
    return inlineValue(raw);
  }
  return undefined;
}

/** The `name` of a `SKILL.md`, or undefined when its frontmatter has none. */
export function skillName(content: string): string | undefined {
  return frontmatterValue(content, "name");
}

/** The `description` of a `SKILL.md`, or undefined when its frontmatter has none. */
export function skillDescription(content: string): string | undefined {
  return frontmatterValue(content, "description");
}

/** A `SKILL.md`'s text after its frontmatter, or the whole text when it has none. */
export function skillBody(content: string): string {
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return text.trim();
  const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  return (close === -1 ? text : lines.slice(close + 1).join("\n")).trim();
}

/** Reads the directories the step gave: the skills that can be loaded, and the ones it skips. */
export function readGivenSkills(paths: readonly string[]): GivenSkills {
  const skills: GivenSkill[] = [];
  const skipped: SkippedSkill[] = [];
  const names = new Set<string>();
  for (const path of paths) {
    let directory = path;
    let file = join(path, "SKILL.md");
    try {
      if (statSync(path).isFile()) {
        if (basename(path) !== "SKILL.md") {
          skipped.push({ path, reason: "the given path is not a skill directory" });
          continue;
        }
        directory = dirname(path);
        file = path;
      }
    } catch {
      skipped.push({ path, reason: "SKILL.md cannot be read" });
      continue;
    }
    let content: string;
    try {
      content = readFileSync(file, "utf8");
    } catch {
      skipped.push({ path, reason: "SKILL.md cannot be read" });
      continue;
    }
    const name = skillName(content);
    if (name === undefined) {
      skipped.push({ path, reason: "SKILL.md has no name" });
      continue;
    }
    if (!SKILL_NAME.test(name) || name.length > 64) {
      skipped.push({ path, reason: `the name "${name}" is not a skill name` });
      continue;
    }
    if (names.has(name)) {
      skipped.push({ path, reason: `the name "${name}" is already given` });
      continue;
    }
    names.add(name);
    skills.push({ path: directory, name });
  }
  return { skills, skipped };
}

/** The most characters of a description the prompt carries, then `...`. */
export const MAX_PROMPT_DESCRIPTION_CHARS = 160;

/** A description on one line, cut at the cap. */
export function promptDescription(description: string): string {
  const oneLine = description.replace(/\s+/g, " ").trim();
  if (oneLine.length <= MAX_PROMPT_DESCRIPTION_CHARS) return oneLine;
  return `${oneLine.slice(0, MAX_PROMPT_DESCRIPTION_CHARS).trimEnd()}...`;
}

/** One skill as a list names it. */
export interface ListedSkill {
  readonly name: string;
  /** The description from its `SKILL.md`, on one line and cut short. */
  readonly description?: string | undefined;
  /** The absolute path of its `SKILL.md`. */
  readonly file: string;
}

/** The skills in these folders, each with what a list says of it. */
export function listedSkills(folders: readonly string[]): readonly ListedSkill[] {
  return readGivenSkills(folders).skills.map((skill) => {
    const file = join(skill.path, "SKILL.md");
    let description: string | undefined;
    try {
      description = skillDescription(readFileSync(file, "utf8"));
    } catch {
      description = undefined;
    }
    const line = description === undefined ? "" : promptDescription(description);
    return { name: skill.name, ...(line === "" ? {} : { description: line }), file };
  });
}

/** What the list says of itself, before its lines. */
export const SKILL_LIST_HEAD =
  "You have these skills. Read a skill's SKILL.md only when the person's request fits its description or names the skill, and then follow it.";

/**
 * The list a session is told, one line for each skill; undefined when no folder
 * is a skill. A description is cut at `MAX_PROMPT_DESCRIPTION_CHARS`, so a line
 * is at most that, its name (64), its path and 9 characters more: thirty skills
 * with 20-character names and 70-character paths come to less than 9,000
 * characters.
 */
export function skillList(folders: readonly string[]): string | undefined {
  const lines = listedSkills(folders).map(
    (skill) => `- ${skill.name}: ${skill.description === undefined ? "" : `${skill.description} `}(${skill.file})`,
  );
  return lines.length === 0 ? undefined : [SKILL_LIST_HEAD, ...lines].join("\n");
}

/**
 * The prompt of a session of an agent that is told the list: the list comes
 * first in a new session, and again when the request says the session lost it.
 * A session that goes on otherwise has it already.
 */
export function sessionPrompt(
  request: { readonly prompt: string; readonly skills?: readonly string[] | undefined; readonly skillsAgain?: boolean | undefined },
  resumeSession: string | undefined,
): string {
  if (resumeSession !== undefined && request.skillsAgain !== true) return request.prompt;
  const list = skillList(request.skills ?? []);
  return list === undefined ? request.prompt : `${list}\n\n${request.prompt}`;
}
