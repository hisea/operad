import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_PROMPT_DESCRIPTION_CHARS,
  SKILL_LIST_HEAD,
  promptDescription,
  readGivenSkills,
  sessionPrompt,
  skillDescription,
  skillList,
  skillName,
} from "../../../src/agents/worker/skills.ts";
import { cleanupTempRoots, tempRoot } from "../../support.ts";

afterAll(cleanupTempRoots);

async function skill(dir: string, name: string, description = "does the thing"): Promise<string> {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\nSay ${name}.\n`);
  return dir;
}

describe("skillName", () => {
  test("reads the name from the frontmatter, quoted or not", () => {
    expect(skillName("---\nname: one\ndescription: x\n---\n")).toBe("one");
    expect(skillName('---\nname: "two"\ndescription: x\n---\n')).toBe("two");
    expect(skillName("---\nname: three # comment\n---\n")).toBe("three");
  });

  test("a file without frontmatter or without a name has none", () => {
    expect(skillName("Say this.\n")).toBeUndefined();
    expect(skillName("---\ndescription: x\n---\n")).toBeUndefined();
  });

  test("reads a block scalar name as well, and ends at the block", () => {
    expect(skillName("---\nname: |\n  blocked\n---\n")).toBe("blocked");
    expect(skillName("---\nname: >-\n  folded\n  name\n---\n")).toBe("folded name");
    expect(skillName("---\nname: |\n---\n")).toBeUndefined();
  });
});

describe("skillDescription", () => {
  test("reads the description from the frontmatter, quoted or not", () => {
    expect(skillDescription("---\nname: one\ndescription: does the thing\n---\n")).toBe("does the thing");
    expect(skillDescription("---\nname: one\ndescription: 'does it'\n---\n")).toBe("does it");
    expect(skillDescription("---\nname: one\n---\n")).toBeUndefined();
    expect(skillDescription("---\nname: one\ndescription: >-\n  does the\n  thing\n---\n")).toBe("does the thing");
  });

  test("reads literal and folded block scalars, chomping and a comment after the indicator", () => {
    expect(skillDescription("---\nname: one\ndescription: |\n  first line\n  second line\n---\n")).toBe(
      "first line\nsecond line",
    );
    expect(skillDescription("---\nname: one\ndescription: |-\n  first\n  second\n---\n")).toBe("first\nsecond");
    expect(skillDescription("---\nname: one\ndescription: >+\n  first\n\n  second\n---\n")).toBe(
      "first\nsecond",
    );
    expect(skillDescription("---\nname: one\ndescription: | # a comment\n  first\n---\n")).toBe("first");
    expect(skillDescription("---\nname: one\ndescription: |\n---\n")).toBeUndefined();
  });

  test("a quoted description keeps a # inside it, and an unquoted one ends at a comment", () => {
    expect(skillDescription('---\nname: one\ndescription: "uses # in text"\n---\n')).toBe("uses # in text");
    expect(skillDescription("---\nname: one\ndescription: 'uses # too'\n---\n")).toBe("uses # too");
    expect(skillDescription('---\nname: one\ndescription: "quoted" # comment\n---\n')).toBe("quoted");
    expect(skillDescription("---\nname: one\ndescription: plain # comment\n---\n")).toBe("plain");
  });
});

describe("readGivenSkills", () => {
  test("keeps each readable skill directory and its name", async () => {
    const root = await tempRoot();
    const one = await skill(join(root, "one"), "one");
    const two = await skill(join(root, "two"), "two");
    const read = readGivenSkills([one, two]);
    expect(read.skills).toEqual([
      { path: one, name: "one" },
      { path: two, name: "two" },
    ]);
    expect(read.skipped).toEqual([]);
  });

  test("skips an unreadable SKILL.md, a missing name and an unsafe name, with a reason each", async () => {
    const root = await tempRoot();
    const missing = join(root, "missing");
    mkdirSync(missing);
    const unnamed = join(root, "unnamed");
    mkdirSync(unnamed);
    writeFileSync(join(unnamed, "SKILL.md"), "---\ndescription: x\n---\n");
    const unsafe = await skill(join(root, "unsafe"), "../escape");
    const read = readGivenSkills([missing, unnamed, unsafe]);
    expect(read.skills).toEqual([]);
    expect(read.skipped).toEqual([
      { path: missing, reason: "SKILL.md cannot be read" },
      { path: unnamed, reason: "SKILL.md has no name" },
      { path: unsafe, reason: 'the name "../escape" is not a skill name' },
    ]);
  });

  test("a second directory with the same name is skipped", async () => {
    const root = await tempRoot();
    const one = await skill(join(root, "one"), "same");
    const two = await skill(join(root, "two"), "same");
    expect(readGivenSkills([one, two])).toEqual({
      skills: [{ path: one, name: "same" }],
      skipped: [{ path: two, reason: 'the name "same" is already given' }],
    });
  });
});

describe("promptDescription", () => {
  test("a long description is one line, cut at the cap", () => {
    const long = "x".repeat(MAX_PROMPT_DESCRIPTION_CHARS + 50);
    expect(promptDescription(long)).toBe(`${long.slice(0, MAX_PROMPT_DESCRIPTION_CHARS)}...`);
    expect(promptDescription("two\n  lines ")).toBe("two lines");
  });
});

describe("skillList", () => {
  test("has a line for each skill, with its description cut and the path of its file, and no body", async () => {
    const root = await tempRoot();
    const one = await skill(join(root, "one"), "one");
    const long = await skill(join(root, "long"), "long", "y".repeat(MAX_PROMPT_DESCRIPTION_CHARS + 1));
    expect(skillList([one, long, join(root, "gone")])).toBe(
      [
        SKILL_LIST_HEAD,
        "- one: does the thing (" + join(one, "SKILL.md") + ")",
        "- long: " + "y".repeat(MAX_PROMPT_DESCRIPTION_CHARS) + "... (" + join(long, "SKILL.md") + ")",
      ].join("\n"),
    );
  });

  test("is nothing for no skills", async () => {
    expect(skillList([])).toBeUndefined();
    expect(skillList([join(await tempRoot(), "gone")])).toBeUndefined();
  });

  test("of thirty skills stays under the stated length", async () => {
    const root = await tempRoot();
    const folders = await Promise.all(
      Array.from({ length: 30 }, (_, index) => {
        const name = "a-skill-of-twenty-" + String(index).padStart(2, "0");
        return skill(join(root, name), name, "z".repeat(1000));
      }),
    );
    const paths = folders.reduce((sum, folder) => sum + join(folder, "SKILL.md").length, 0);
    // The stated length is for paths of 70 characters.
    expect((skillList(folders) ?? "").length - paths + 30 * 70).toBeLessThan(9_000);
  });
});

describe("sessionPrompt", () => {
  test("puts the list first in a new session, and in one that goes on only when it was lost", async () => {
    const skills = [await skill(join(await tempRoot(), "one"), "one")];
    const told = skillList(skills) + "\n\nhello";
    expect(sessionPrompt({ prompt: "hello", skills }, undefined)).toBe(told);
    expect(sessionPrompt({ prompt: "hello", skills }, "s1")).toBe("hello");
    expect(sessionPrompt({ prompt: "hello", skills, skillsAgain: true }, "s1")).toBe(told);
    expect(sessionPrompt({ prompt: "hello" }, undefined)).toBe("hello");
  });
});
