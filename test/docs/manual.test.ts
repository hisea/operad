/**
 * The user manual (`docs/user/`) against the program: every setting of every
 * settings schema is in it, it names no setting there is not, its examples are
 * taken by the readers of the files, and its links lead somewhere.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  manualFiles,
  outOfDate,
  readSchema,
  ROOT,
  schemasOf,
  settingLine,
  settingRows,
  withSettings,
} from "../../scripts/manual.ts";
import { agentSettingsFor } from "../../src/agents/settings.ts";
import { validateBotsSettings } from "../../src/bots/index.ts";
import { DEFAULT_MEMORY_CAPS } from "../../src/bots/memory.ts";
import { projectSettingsFromText } from "../../src/tasks/index.ts";
import { nodeRunsOnlyThose } from "../../src/projects/node-agent.ts";
import { unknownWorkerNodeReason, workerNodeDoesNotAnswer } from "../../src/projects/worker-nodes.ts";
import { defaultProjectSettings } from "../../src/tasks/project-settings.ts";
import { WAITING_FOR_ACCEPTANCE, waitingForApproval } from "../../src/tasks/waiting.ts";
import { cleanupTempRoots, tempRootSync } from "../support.ts";

afterAll(cleanupTempRoots);

const PAGES = manualFiles();

/** Every settings schema there is, found and not listed, so a new one is missed by nobody. */
const SCHEMAS = ["src/**/*.schema.json", "desktop/*.schema.json"].flatMap((pattern) => [
  ...new Bun.Glob(pattern).scanSync({ cwd: ROOT }),
]).sort();

/** The same file in two packages; the manual lists it once. */
const TWIN = { of: "src/tasks/project.schema.json", at: "src/projects/project.schema.json" };

type Json = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The names a schema's properties have, wherever they are in it, read without the script that makes the lists. */
function propertyNames(node: unknown): readonly string[] {
  if (Array.isArray(node)) return node.flatMap(propertyNames);
  if (!isRecord(node)) return [];
  return Object.entries(node).flatMap(([key, value]) =>
    key === "properties" && isRecord(value) ? [...Object.keys(value), ...Object.values(value).flatMap(propertyNames)] : propertyNames(value),
  );
}

/** The text a person wrote: no made lists and no examples. */
function prose(page: string): string {
  return page
    .replaceAll(/^<!-- settings: [\s\S]*?^<!-- \/settings -->$/gmu, "")
    .replaceAll(/^ *```[\s\S]*?^ *```$/gmu, "");
}

function examples(page: string): readonly { readonly file: string; readonly text: string }[] {
  return [...page.matchAll(/^ *```json (\S+)\n([\s\S]*?)^ *```$/gmu)].map((match) => ({ file: match[1] ?? "", text: match[2] ?? "" }));
}

describe("the settings in the manual", () => {
  test("every schema is listed by one page, and the two copies of the project's are one", () => {
    const listed = [...PAGES.values()].flatMap(schemasOf).sort();
    expect(listed).toEqual(SCHEMAS.filter((path) => path !== TWIN.at));
    expect(readFileSync(join(ROOT, TWIN.at), "utf8")).toBe(readFileSync(join(ROOT, TWIN.of), "utf8"));
  });

  test("every property of every schema, nested ones too, has a line with its type, its default and what it does", () => {
    const missing: string[] = [];
    for (const [name, page] of PAGES) {
      for (const path of schemasOf(page)) {
        const schema = readSchema(path);
        const rows = settingRows(schema);
        const listed = new Set(rows.flatMap((row) => row.path.replaceAll("[]", "").split(".")));
        // A name with dots in it, such as io.operad.desktop, is in the path as it is.
        const known = (property: string): boolean => listed.has(property) || rows.some((row) => row.path.includes(property));
        missing.push(...propertyNames(schema).filter((property) => !known(property)).map((property) => `${path}: ${property}`));
        for (const row of rows) {
          if (!page.includes(`\n${settingLine(row)}\n`)) missing.push(`${name}: ${row.path}`);
          if (row.text.trim() === "") missing.push(`${path}: ${row.path} says nothing`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  test("a setting of a shared shape names the shape, and the shape's line says every form its schema takes", () => {
    const page = PAGES.get("settings-theme.md") ?? "";
    const rows = new Map(settingRows(readSchema("desktop/theme.schema.json")).map((row) => [row.path, row]));
    const forms: Readonly<Record<string, { readonly used: string; readonly says: readonly string[] }>> = {
      "<color>": { used: "color.now", says: ["`#rgb`", "`#rgba`", "`#rrggbb`", "`#rrggbbaa`", "`oklch(", "`{color.now}`"] },
      "<font family>": { used: "font.read", says: ['`"Inter"`', '`["Inter", "sans-serif"]`', "`{font.sans}`"] },
      "<size>": { used: "radius.8", says: ["0 or more", '`{ "value": 12, "unit": "px" }`', "`12px`", "`{size.control}`"] },
      "<number>": { used: "opacity.disabled", says: ["from 0 to 1", "another token"] },
      "<shadow>": { used: "shadow.pop", says: ["`inset`", "`#rrggbb`", "`rgb()`", "`rgba()`", "`0 1px 2px rgba(0,0,0,.2)`", "`{shadow.lift}`"] },
    };
    for (const [shape, { used, says }] of Object.entries(forms)) {
      expect([used, rows.get(used)?.type]).toEqual([used, `\`${shape}\``]);
      const line = page.split("\n").find((one) => one.startsWith(`- \`${shape}\` (`)) ?? "";
      expect([shape, says.filter((form) => !line.includes(form))]).toEqual([shape, []]);
    }
    // No setting of any file is of a shape that has no line.
    for (const path of SCHEMAS) {
      const listed = settingRows(readSchema(path));
      const named = listed.flatMap((row) => /^`(<[a-z ]+>)`$/u.exec(row.type)?.[1] ?? []);
      expect([path, named.filter((shape) => !listed.some((row) => row.path === shape && row.text !== ""))]).toEqual([path, []]);
    }
  });

  test("the lists are what the schemas say now", () => {
    expect([...outOfDate().keys()]).toEqual([]);
  });

  test("two lists on a page, still empty, are each filled, and what is between them stays", () => {
    const root = tempRootSync("operad-manual-");
    const schema = (key: string): string =>
      JSON.stringify({ properties: { [key]: { type: "integer", minimum: 1, default: 2, description: `What ${key} does.` } } });
    writeFileSync(join(root, "a.json"), schema("first"));
    writeFileSync(join(root, "b.json"), schema("second"));
    const page = "<!-- settings: a.json -->\n<!-- /settings -->\n\n## Between\n\n<!-- settings: b.json -->\n<!-- /settings -->\n";
    const line = (key: string): string => `- \`${key}\` (whole number; default \`2\`; 1 or more): What ${key} does.`;
    const filled = `<!-- settings: a.json -->\n\n${line("first")}\n\n<!-- /settings -->\n\n## Between\n\n<!-- settings: b.json -->\n\n${line("second")}\n\n<!-- /settings -->\n`;
    expect(withSettings(page, root)).toBe(filled);
    expect(withSettings(filled, root)).toBe(filled);
  });

  test("a property no page has yet makes the manual out of date", () => {
    const root = tempRootSync("operad-manual-");
    mkdirSync(join(root, "docs/user"), { recursive: true });
    const property = { type: "boolean", description: "What it does." };
    writeFileSync(join(root, "a.json"), JSON.stringify({ properties: { one: property } }));
    const page = withSettings("# A page\n\n<!-- settings: a.json -->\n<!-- /settings -->\n", root);
    writeFileSync(join(root, "docs/user/index.md"), page);
    expect([...outOfDate(root).keys()]).toEqual([]);
    writeFileSync(join(root, "a.json"), JSON.stringify({ properties: { one: property, two: property } }));
    expect([...outOfDate(root).keys()]).toEqual(["docs/user/index.md"]);
  });
});

/** Words in code marks that look like a setting and are something else. A new one is added here on purpose. */
const NOT_SETTINGS = new Set([
  // The agents, and the levels of access and other values.
  "claude", "codex", "pi", "grok", "agy", "radian", "plan", "edits", "full", "hard", "null", "paused", "false", "accept",
  // Commands, branches, folders and what a command prints.
  "sudo", "su", "pkill", "killall", "open", "nsh", "main", "origin", "ios", "wiki", "Inbox", "telegram", "themes", "operad-desktop", "FAIL",
  // The environment, and an example's name.
  "OPERAD_HOME", "OPERAD_PORT", "OPERAD_MCP_URL", "OPERAD_TOKEN", "OPERAD_TOKEN_FILE", "OPERAD_NODE_DIR", "$OPERAD_HOME", "greeter-lead", "linux", "linux-agents",
  // What the pasted JSON of a tool server calls its environment.
  "env",
  // Files.
  "access-grants.json", "agents.json", "bots.json", "desktop.json", "desktop-updates.json", "listen.json", "mcp-secrets.json", "node.json", "projects.json", "tailnet.json",
  "telegram.json", "profile.md", "review.md", "work.md", "serve.log", "store.sqlite", "operad.app", "light.tokens",
  // The tools of a session that leads tasks and of a bot, and the name of a queue.
  "add_knowledge_note", "default", "read_manual", "search_manual",
  "accept_task", "answer_question", "change_schedule", "close_task", "dismiss_findings", "list_inbox", "list_projects", "list_scheduled",
  "list_tasks", "move_task_to_front", "open_review", "open_task", "pause_scheduled", "propose_settings_change", "read_project_settings",
  "queue_status", "read_task", "rename_task", "reply_to_task", "report_on_task", "resume_scheduled", "run_checks_again", "run_scheduled_now",
  "today", "zone",
  // What an event of a trigger is made of, and the program and brief of its example.
  "text", "url", "http", "https", "gh", "triage.md",
  "doctor", "ageMs",
]);

describe("what the manual says", () => {
  test("names radian only where the names agents.json takes are listed", () => {
    expect([...PAGES].filter(([, text]) => /radian/iu.test(text)).map(([page]) => page)).toEqual(["settings-agents.md"]);
  });

  test("names no setting that no schema has", () => {
    const paths = SCHEMAS.flatMap((path) => settingRows(readSchema(path)).map((row) => row.path.replaceAll("[]", "")));
    const known = (name: string): boolean => paths.some((path) => `.${path}.`.includes(`.${name}.`));
    const unknown = [...PAGES].flatMap(([page, text]) =>
      [...prose(text).matchAll(/`([a-zA-Z$][\w$]*(?:[.-][\w$<>]+)*)`/gu)]
        .map((match) => match[1] ?? "")
        .filter((name) => !known(name) && !NOT_SETTINGS.has(name))
        .map((name) => `${page}: ${name}`),
    );
    expect(unknown).toEqual([]);
  });

  test("gives a bot the levels of access its schema has, and the same one when none is chosen", () => {
    const row = settingRows(readSchema("src/bots/bots.schema.json")).find((one) => one.path === "bots.<bot>.access");
    const levels = [...(PAGES.get("access.md") ?? "").matchAll(/^- \*\*[^*]+\*\* \(`(\w+)`\): (.*)$/gmu)];
    expect(levels.map((level) => `\`${level[1] ?? ""}\``).join(", ")).toBe(row?.allowed ?? "");
    const unset = levels.filter((level) => level[2]?.includes("unless another is chosen")).map((level) => level[1]);
    expect(unset).toEqual([/Without it: (\w+)\./u.exec(row?.text ?? "")?.[1]]);
    // What the page says of a level is what the schema says of it; full, which asks for nothing, is said in other words.
    const said = new Map((row?.text ?? "").replace(/^[^:]*: /u, "").split("; ").map((part) => [part.split(" ")[0], part]));
    const others = levels.filter((level) => level[1] !== "full").flatMap(([, name, text]) =>
      (text ?? "").split(". ").filter((part) => !part.startsWith("A bot has")).map((part) => part.replace(/\.$/u, "").toLowerCase())
        .filter((part) => !said.get(name)?.endsWith(part) && !said.get(name)?.includes(`${part}, `)).map((part) => `${name ?? ""}: ${part}`));
    expect(others).toEqual([]);
    expect(said.get("full")).toStartWith("full asks for nothing.");
  });

  test("gives the defaults the server uses", () => {
    const defaults = (path: string): ReadonlyMap<string, string> =>
      new Map(settingRows(readSchema(path)).filter((row) => row.fallback.startsWith("default ")).map((row) => [row.path, row.fallback]));
    const shown = (value: unknown): string => `default \`${typeof value === "string" ? value : JSON.stringify(value)}\``;
    const project = defaults(TWIN.of);
    const used = Object.entries(defaultProjectSettings()).filter(([key]) => project.has(key));
    expect(used.map(([key]) => key).sort()).toEqual(
      ["acceptByPerson", "checks", "commandTimeoutSecs", "defaultQueue", "doneBy", "mainBranch", "mergedCheck", "prepare", "queues", "worktreeRoot"],
    );
    for (const [key, value] of used) expect([key, project.get(key)]).toEqual([key, shown(value)]);
    const agents = defaults("src/agents/agents.schema.json");
    for (const [key, value] of Object.entries(agentSettingsFor({ agents: {} }, "claude"))) expect([key, agents.get(`agents.<agent>.${key}`)]).toEqual([key, shown(value)]);
    const bots = defaults("src/bots/bots.schema.json");
    for (const [key, value] of Object.entries(DEFAULT_MEMORY_CAPS)) expect([key, bots.get(`memoryCaps.${key}`)]).toEqual([key, shown(value)]);
  });

  test("quotes the reasons a task waits as the server says them", () => {
    const said = [
      WAITING_FOR_ACCEPTANCE, waitingForApproval("…"), waitingForApproval("approve"), "waiting for tasks: …", "waiting to merge",
      workerNodeDoesNotAnswer("…"), workerNodeDoesNotAnswer("linux"), unknownWorkerNodeReason("…", "…"), nodeRunsOnlyThose({ queue: "linux-agents", name: "linux" }),
    ];
    const quoted = [...PAGES.values()].flatMap((text) => [...prose(text).matchAll(/`((?:waiting (?:for|to) |worker node |queue "[^"]*" names )[^`]*)`/gu)].map((match) => match[1] ?? ""));
    expect([...new Set(quoted)].sort()).toEqual([...said].sort());
  });

  test("gives examples that the readers of the files take", () => {
    const home = tempRootSync("operad-manual-");
    /** The keys of a value its schema does not have. */
    const strangers = (value: unknown, node: Json, root: Json, at: string): readonly string[] => {
      const ref = node["$ref"];
      const defs = root["$defs"];
      const target = typeof ref === "string" && isRecord(defs) ? defs[ref.split("/").at(-1) ?? ""] : node;
      const shape = isRecord(target) ? target : {};
      const choices = [shape["oneOf"], shape["anyOf"]].flatMap((list) => (Array.isArray(list) ? list.filter(isRecord) : []));
      if (choices.length > 0 && shape["properties"] === undefined) {
        return choices.map((choice) => strangers(value, choice, root, at)).sort((left, right) => left.length - right.length)[0] ?? [];
      }
      if (Array.isArray(value)) {
        const items = shape["items"];
        return isRecord(items) ? value.flatMap((item) => strangers(item, items, root, `${at}[]`)) : [];
      }
      if (!isRecord(value)) return [];
      const properties = isRecord(shape["properties"]) ? shape["properties"] : {};
      return Object.entries(value).flatMap(([key, inner]) => {
        const next = properties[key] ?? shape["additionalProperties"];
        return isRecord(next) ? strangers(inner, next, root, `${at}.${key}`) : [`${at}.${key}`];
      });
    };
    const seen: string[] = [];
    for (const [page, text] of PAGES) {
      for (const example of examples(text)) {
        const name = example.file === "mine.tokens" ? "theme" : (example.file.split("/").at(-1) ?? "").replace(".json", "");
        const path = SCHEMAS.find((one) => one !== TWIN.at && one.endsWith(`/${name}.schema.json`));
        expect([page, example.file, path === undefined]).toEqual([page, example.file, false]);
        const schema = readSchema(path ?? "");
        const value: unknown = JSON.parse(example.text);
        expect([page, strangers(value, schema, schema, example.file)]).toEqual([page, []]);
        if (name === "project" && isRecord(value)) {
          // A page about one setting shows that one; the queues every file has are left out.
          projectSettingsFromText(JSON.stringify({ queues: { default: { agents: ["claude"] } }, ...value }));
        }
        if (name === "bots") validateBotsSettings(home, value);
        seen.push(name);
      }
    }
    expect([...new Set(seen)].sort()).toEqual(["agents", "bots", "desktop-updates", "listen", "project", "tailnet", "telegram", "theme"]);
    // Every JSON example says which file it is, or it would not be read here.
    expect([...PAGES].filter(([, text]) => /^ *```json$/mu.test(text)).map(([page]) => page)).toEqual([]);
  });

  test("says first in each page what the page answers, and the index has one line for each", () => {
    const first = (text: string): string => text.split("\n").slice(1).find((line) => line !== "") ?? "";
    expect([...PAGES].filter(([, text]) => !/^Answers: .+\.$/u.test(first(text))).map(([page]) => page)).toEqual([]);
    const index = (PAGES.get("index.md") ?? "").split("\n");
    const lines = [...PAGES.keys()].filter((page) => page !== "index.md").map((page) => {
      const title = /^# (.+)$/mu.exec(PAGES.get(page) ?? "")?.[1] ?? "";
      return [page, index.filter((line) => line.startsWith(`- [${title}](${page}): `)).length];
    });
    expect(lines.filter(([, count]) => count !== 1)).toEqual([]);
  });

  test("links only to pages it has, and the index links to every one", () => {
    const targets = (text: string): readonly string[] =>
      [...prose(text).matchAll(/\]\(([^)]+)\)/gu)].map((match) => match[1] ?? "").filter((target) => !target.startsWith("https://"));
    const dead = [...PAGES].flatMap(([page, text]) => targets(text).filter((target) => !PAGES.has(target)).map((target) => `${page}: ${target}`));
    expect(dead).toEqual([]);
    const linked = new Set(targets(PAGES.get("index.md") ?? ""));
    expect([...PAGES.keys()].filter((page) => page !== "index.md" && !linked.has(page))).toEqual([]);
  });

  test("has one title a page, is in English, and holds no internal name and no person's folder", () => {
    const wrong: string[] = [];
    for (const [page, text] of PAGES) {
      if ([...prose(text).matchAll(/^# /gmu)].length !== 1 || !text.startsWith("# ")) wrong.push(`${page}: the title`);
      for (const found of text.matchAll(/\p{Script=Han}|\/Users\/|\b(?:modules?|facts?|adapters?|worktree pipeline)\b/giu)) wrong.push(`${page}: ${found[0]}`);
    }
    expect(wrong).toEqual([]);
  });

  test("the README in both languages leads to it", () => {
    for (const readme of ["README.md", "README.zh-CN.md"]) {
      expect([readme, readFileSync(join(ROOT, readme), "utf8").includes("](docs/user/index.md)")]).toEqual([readme, true]);
    }
  });
});
