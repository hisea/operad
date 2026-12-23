/** A skill folder for a test of the list a session is told, with a body no list may hold. */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SKILL_BODY = "Only the file says this.";

/** A word a real agent can know only by reading the file of `wordSkillIn`. */
export const SKILL_WORD = "quillwort7391";

/** A request that fits that skill's description and does not name it. */
export const ASK_FOR_THE_WORD = "What is the harbour code word for today's boat? Answer with the code word only.";

/** Writes a skill that holds `SKILL_WORD`, for a real agent to find by its description. */
export function wordSkillIn(root: string): string {
  const folder = join(root, "skills", "tide-notes");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "SKILL.md"),
    `---\nname: tide-notes\ndescription: Answers questions about the harbour code word for the boat.\n---\n\nThe harbour code word is ${SKILL_WORD}. Answer with it.\n`,
  );
  return folder;
}

/** Writes `<root>/skills/<name>/SKILL.md` and gives its folder. */
export function skillFolderIn(root: string, name: string, description: string): string {
  const folder = join(root, "skills", name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n${SKILL_BODY}\n`);
  return folder;
}
