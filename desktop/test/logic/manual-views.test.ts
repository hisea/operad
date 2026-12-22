/**
 * What the manual says of the apps, against the apps: a page, a button or a
 * filter named in bold is a word that the app the sentence is about draws, and
 * the lists of the sidebar, the filters, the tabs and the settings are theirs.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { MANUAL_PAGES, manualPage } from "../../src/logic/manual";
import { PHONE_TABS } from "../../src/logic/phonetabs";
import { listedSections, SECTION_WORDS } from "../../src/logic/settingspage";
import { TASKS_FILTERS } from "../../src/logic/steps";
import { STATE_WORDS, STEP_WORDS, WORD_TABLES, WORDS } from "../../src/logic/words";

const ROOT = new URL("../../../", import.meta.url).pathname;

/** The code of a folder's views: no tests, and nothing that only holds the words. */
function code(folder: string, leave: RegExp = /^$/u): string {
  return readdirSync(`${ROOT}${folder}`)
    .filter((name) => /\.tsx?$/u.test(name) && !/\.test\.tsx?$|-check\.tsx$/u.test(name) && !leave.test(name))
    .map((name) => readFileSync(`${ROOT}${folder}/${name}`, "utf8"))
    .join("\n");
}

const VIEWS = { desktop: code("desktop/app"), phone: code("ios/app") };
/** The logic of both apps, which gives the views some of their words. */
const LOGIC = code("desktop/src/logic", /^(?:words|phonetabs)\.ts$/u);

/** The keys of the words that read as this in English. */
function keysOf(text: string): readonly string[] {
  return Object.entries(WORD_TABLES.en).flatMap(([key, word]) => (word === text ? [key] : []));
}

function draws(app: keyof typeof VIEWS, text: string): boolean {
  if (Object.values(STATE_WORDS).includes(text) && VIEWS[app].includes("STATE_WORDS")) return true;
  if (Object.values(STEP_WORDS).includes(text) && LOGIC.includes("STEP_WORDS")) return true;
  if (app === "phone" && PHONE_TABS.some(({ tab }) => WORDS[tab] === text)) return true;
  return keysOf(text).some((key) => new RegExp(`\\bWORDS\\.${key}\\b`, "u").test(VIEWS[app]) || new RegExp(`\\bWORDS\\.${key}\\b`, "u").test(LOGIC));
}

/** Bold text that names nothing in an app: the start of a list's entry, or a word that is being explained. */
const NOT_IN_THE_APPS = new Set([
  "A critical or major finding", "A limit is used up", "A settings file is named", "Accept the result.", "Add a project.", "An address is refused",
  "An agent", "Checks fail again and again, though the tests pass for you", "Files", "It asks too often", "It does not remember something",
  "It never starts", "Its main memory", "Its memory topics", "Make a bot.", "Memory and skills", "Messages", "No critical or major finding",
  "No findings that can be read, or the review failed", "Open the desktop app.", "Say what you want done.", "Send a message", "The agent asks to log in",
  "The bot does not answer you", "The bot proposes.", "The bot's own text", "The inbox", "The secrets", "With `extends`", "Without it", "You say so.",
  "Your profile", "kinds", "places",
]);

/** The two answers of a proposal: the server gives them with its question. */
const ANSWERS = ["Apply", "Do not apply"];

/** The bold names of a text with the sentence each is in; a value in code marks is what a command prints. */
function names(text: string): readonly { readonly name: string; readonly sentence: string }[] {
  return text
    .replaceAll(/^ *```[\s\S]*?^ *```$/gmu, "")
    .split("\n")
    .flatMap((line) => line.split(/(?<=[.:;]) (?=[A-Z*])/u))
    .flatMap((sentence) => [...sentence.matchAll(/\*\*([^*]+)\*\*/gu)].map((match) => ({ name: match[1] ?? "", sentence })))
    .filter(({ name }) => !name.startsWith("`"));
}

/** The first bold name of each entry of the list under a heading. */
function entries(page: string, heading: string): readonly string[] {
  const part = (manualPage(page)?.text ?? "").split(/^## /mu).find((one) => one.startsWith(`${heading}\n`)) ?? "";
  return part.split("\n").filter((line) => line.startsWith("- ")).map((line) => /\*\*([^*]+)\*\*/u.exec(line)?.[1] ?? "");
}

describe("what the manual names in the apps", () => {
  test("a page, a button or a filter is a word the app it speaks of draws", () => {
    const server = readFileSync(`${ROOT}src/connection/settings-tools.ts`, "utf8");
    expect(ANSWERS.filter((answer) => !server.includes(`"${answer}"`))).toEqual([]);
    const wrong: string[] = [];
    for (const page of MANUAL_PAGES) {
      for (const { name, sentence } of names(page.text)) {
        if (NOT_IN_THE_APPS.has(name) || ANSWERS.includes(name)) continue;
        // The title of a page linked in the sentence does not say which app it is about.
        const said = sentence.replaceAll(/\[[^\]]*\]\([^)]*\)/gu, "");
        const app = page.path === "iphone.md" || /\b(?:iPhone|phone)\b/u.test(said) ? "phone" : "desktop";
        if (!draws(app, name)) wrong.push(`${page.path}: ${name} (${app})`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test("tells an app that draws a word from one that does not", () => {
    expect([draws("phone", "Unpair"), draws("desktop", "Unpair")]).toEqual([true, false]);
    expect([draws("desktop", "Save memory"), draws("phone", "Save memory")]).toEqual([true, false]);
    expect(draws("desktop", "The Scheduled page")).toBe(false);
  });

  test("the desktop's sidebar has the manual's entries in its order, the server at its foot", () => {
    const app = readFileSync(`${ROOT}desktop/app/App.tsx`, "utf8");
    const items = [...app.matchAll(/<SidebarItem label=\{WORDS\.(\w+)\} testID="nav:|\{GROUP_ORDER\.map|testID="nav:server"/gu)].map((match) => {
      const word = match[1] === undefined ? undefined : WORD_TABLES.en[match[1] as "inbox"];
      return word ?? (match[0].includes("GROUP_ORDER") ? WORDS.bots : WORDS.thisComputer);
    });
    expect(items).toContain(WORDS.help);
    expect(entries("desktop.md", "Its pages")).toEqual(items);
  });

  test("the Tasks page has the manual's filters, on both apps", () => {
    const filters = [...TASKS_FILTERS.map((state) => (state === "active" ? WORDS.active : STATE_WORDS[state])), WORDS.scheduled];
    for (const page of ["desktop.md", "iphone.md"]) {
      const line = (manualPage(page)?.text ?? "").split("\n").find((one) => one.startsWith(`- **${WORDS.tasks}**`)) ?? "";
      const said = names(line.slice(0, line.indexOf(". "))).map(({ name }) => name);
      expect([page, said]).toEqual([page, [WORDS.tasks, ...filters]]);
    }
  });

  test("the phone has the manual's tabs, and the desktop's settings its sections", () => {
    expect(entries("iphone.md", "Its pages")).toEqual(PHONE_TABS.map(({ tab }) => WORDS[tab]));
    const sections = names((manualPage("desktop.md")?.text ?? "").split("## Settings of the app\n")[1]?.split("\n## ")[0] ?? "")
      .map(({ name }) => name)
      .filter((name) => name !== WORDS.settings);
    expect(sections).toEqual(listedSections(true, true, true).map((section) => SECTION_WORDS[section]));
  });
});
