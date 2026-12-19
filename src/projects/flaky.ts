/**
 * Flaky handling kept from the old repository: a test that failed and then
 * passed on its own rerun is counted per test name, and its failure excerpt,
 * file and reproduce command are recorded so it can be fixed. Plans are gone;
 * the records stay in the store.
 */

import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { MachineLoad } from "../platform/load.ts";
import { isRecord } from "../platform/support.ts";
import type { JsonObject, JsonValue, Store } from "../store/index.ts";
import { flakyLoadLimitOf } from "./notcode.ts";
import type { FailedRerun } from "./settings.ts";

const MASK = "***";
const SECRET_NAME = /(KEY|TOKEN|SECRET|PASS|PASSWORD|AUTH|CREDENTIAL)/i;
const SECRET_MIN_CHARS = 6;

/** The store object kind for a test's flaky occurrences. */
export const FLAKY_TEST_TYPE = "flaky-test";

/** The store object kind for rerun pass counts. */
export const RERUN_COUNT_TYPE = "rerun-count";

export interface FlakyOccurrence {
  readonly task: string;
  readonly at: number;
  readonly file: string | undefined;
  /** The line the command's `failed.match` found and the lines before it. */
  readonly excerpt: string;
  readonly stress?: string | undefined;
  readonly rule?: string | undefined;
  /** The machine load when the test passed on its own rerun. */
  readonly load?: { readonly load1: number; readonly cores: number } | undefined;
}

export interface FlakyRecord {
  readonly repository: string;
  readonly name: string;
  readonly occurrences: readonly FlakyOccurrence[];
  readonly task?: string | undefined;
}

/** The text with secret values and secret-named environment values shown as `***`. */
export function maskSecrets(
  text: string,
  secrets: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const values = new Set<string>();
  for (const value of secrets) if (value.length > 0) values.add(value);
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && value.length >= SECRET_MIN_CHARS && SECRET_NAME.test(name)) {
      values.add(value);
    }
  }
  let out = text;
  for (const value of [...values].sort((x, y) => y.length - x.length)) {
    out = out.split(value).join(MASK);
  }
  return out;
}

const FILE_HEADER = /^(\S+\.(?:test|spec)\.[cm]?[jt]sx?):$/;

/**
 * The line `match` finds for the test, with up to 30 lines before it, and the
 * test file whose header line precedes it.
 */
export function failureExcerpt(
  log: string,
  name: string,
  match: string,
): { readonly excerpt: string; readonly file: string | undefined } {
  const lines = log.replace(/\r\n/g, "\n").split("\n");
  const pattern = new RegExp(match);
  let file: string | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const header = FILE_HEADER.exec(line);
    if (header !== null) file = header[1];
    const found = pattern.exec(line);
    if (found === null || found[1] !== name) continue;
    return {
      excerpt: lines.slice(Math.max(0, index - 30), index + 1).join("\n"),
      file,
    };
  }
  return { excerpt: "", file: undefined };
}

const SEARCH_SKIP_DIRS = new Set(["node_modules", ".git", ".operad-worktrees", ".radian"]);
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

function testFilesUnder(root: string, dir: string, out: string[]): void {
  let entries;
  try {
    entries = readdirSync(dir === "" ? root : join(root, dir), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SEARCH_SKIP_DIRS.has(entry.name)) testFilesUnder(root, path, out);
    } else if (entry.isFile() && TEST_FILE.test(entry.name)) {
      out.push(path);
    }
  }
}

/** The one test file that holds every part of the test's name, or undefined. */
export function searchTestFile(projectPath: string, name: string): string | undefined {
  const parts = name.split(" > ").filter((part) => part !== "");
  if (parts.length === 0) return undefined;
  const hits: string[] = [];
  const files: string[] = [];
  testFilesUnder(projectPath, "", files);
  for (const path of files) {
    let text: string;
    try {
      text = readFileSync(join(projectPath, path), "utf8");
    } catch {
      continue;
    }
    if (parts.every((part) => text.includes(part))) hits.push(path);
  }
  return hits.length === 1 ? hits[0] : undefined;
}

function recordKey(repository: string, name: string): string {
  return `${repository}/${Buffer.from(name).toString("hex")}`;
}

function jsonOccurrence(entry: FlakyOccurrence): JsonObject {
  return {
    task: entry.task,
    at: entry.at,
    excerpt: entry.excerpt,
    ...(entry.file === undefined ? {} : { file: entry.file }),
    ...(entry.stress === undefined ? {} : { stress: entry.stress }),
    ...(entry.rule === undefined ? {} : { rule: entry.rule }),
    ...(entry.load === undefined
      ? {}
      : { load: { load1: entry.load.load1, cores: entry.load.cores } }),
  };
}

function recordOf(key: string, value: JsonObject): FlakyRecord | undefined {
  const repository = value["repository"];
  const name = value["name"];
  const occurrences = value["occurrences"];
  if (typeof repository !== "string" || typeof name !== "string" || !Array.isArray(occurrences)) {
    return undefined;
  }
  const parsed: FlakyOccurrence[] = [];
  for (const item of occurrences) {
    if (!isRecord(item)) continue;
    if (typeof item["task"] !== "string" || typeof item["at"] !== "number") continue;
    const load = item["load"];
    parsed.push({
      task: item["task"],
      at: item["at"],
      file: typeof item["file"] === "string" ? item["file"] : undefined,
      excerpt: typeof item["excerpt"] === "string" ? item["excerpt"] : "",
      ...(typeof item["stress"] === "string" ? { stress: item["stress"] } : {}),
      ...(typeof item["rule"] === "string" ? { rule: item["rule"] } : {}),
      ...(isRecord(load) &&
      typeof load["load1"] === "number" &&
      typeof load["cores"] === "number"
        ? { load: { load1: load["load1"], cores: load["cores"] } }
        : {}),
    });
  }
  void key;
  const task = value["task"];
  return {
    repository,
    name,
    occurrences: parsed,
    ...(typeof task === "string" ? { task } : {}),
  };
}

function writable(record: FlakyRecord): JsonObject {
  return {
    repository: record.repository,
    name: record.name,
    occurrences: record.occurrences.map(jsonOccurrence),
    ...(record.task === undefined ? {} : { task: record.task }),
  };
}

/** Every flaky-test record, optionally only one repository's. */
export function listFlakyTests(store: Store, repository?: string): readonly FlakyRecord[] {
  const records: FlakyRecord[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(FLAKY_TEST_TYPE, {
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const object of page.objects) {
      const record = recordOf(object.id, object.data);
      if (record === undefined) continue;
      if (repository !== undefined && record.repository !== repository) continue;
      records.push(record);
    }
    if (page.next === undefined) break;
    cursor = page.next;
  }
  return records.sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
}

/** The flaky record of one test, or undefined. */
export function flakyTestFor(
  store: Store,
  repository: string,
  name: string,
): FlakyRecord | undefined {
  const object = store.get(FLAKY_TEST_TYPE, recordKey(repository, name));
  return object === undefined ? undefined : recordOf(object.id, object.data);
}

/** True when a record's practiced passes on rerun reach the threshold. */
export function isFlaky(
  record: FlakyRecord,
  threshold: number,
  flakyLoadLimit?: number | undefined,
): boolean {
  if (threshold <= 0) return false;
  return record.occurrences.filter(
    (entry) =>
      entry.load === undefined ||
      entry.load.load1 < flakyLoadLimitOf(flakyLoadLimit, entry.load),
  ).length >= threshold;
}

export interface TrackFlakyInput {
  readonly store: Store;
  readonly repository: string;
  readonly projectPath: string;
  readonly taskId: string;
  readonly names: readonly string[];
  readonly failedBy?: ReadonlyMap<string, FailedRerun> | undefined;
  /** The load when each test passed on its rerun. */
  readonly loads?: ReadonlyMap<string, MachineLoad> | undefined;
  readonly logText: string;
  readonly now: number;
  readonly secrets?: readonly string[] | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

/** Records the tests that failed and then passed alone. Returns how many were recorded. */
export function trackFlakyTests(input: TrackFlakyInput): number {
  let recorded = 0;
  for (const name of input.names) {
    const key = recordKey(input.repository, name);
    const existingObject = input.store.get(FLAKY_TEST_TYPE, key);
    const existing =
      existingObject === undefined ? undefined : recordOf(existingObject.id, existingObject.data);
    const failed = input.failedBy?.get(name);
    const found =
      failed === undefined
        ? { excerpt: "", file: undefined }
        : failureExcerpt(input.logText, name, failed.match);
    const file = found.file ?? searchTestFile(input.projectPath, name);
    const excerpt = maskSecrets(found.excerpt, input.secrets ?? [], input.env ?? process.env);
    const load = input.loads?.get(name);
    const occurrence: FlakyOccurrence = {
      task: input.taskId,
      at: input.now,
      file,
      excerpt,
      ...(load === undefined ? {} : { load: { load1: load.load1, cores: load.cores } }),
      ...(failed?.stress === undefined ? {} : { stress: failed.stress }),
      ...(failed?.rule === undefined ? {} : { rule: failed.rule }),
    };
    const record: FlakyRecord = {
      repository: input.repository,
      name,
      occurrences: [...(existing?.occurrences ?? []), occurrence],
    };
    input.store.put(FLAKY_TEST_TYPE, key, writable(record), "projects:flaky-test");
    recorded += 1;
  }
  return recorded;
}

/** Adds one pass on rerun for each test name. */
export function recordRerunPasses(store: Store, names: readonly string[]): void {
  for (const name of names) {
    const key = Buffer.from(name).toString("hex");
    const existing = store.get(RERUN_COUNT_TYPE, key);
    const count = existing?.data["count"];
    const current = typeof count === "number" ? count : 0;
    store.put(
      RERUN_COUNT_TYPE,
      key,
      { name, count: current + 1 },
      "projects:rerun-count",
    );
  }
}

export interface RerunCount {
  readonly name: string;
  readonly count: number;
}

/** Every counted test, the most frequent first, then by name. */
export function listRerunCounts(store: Store): readonly RerunCount[] {
  const counts: RerunCount[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(RERUN_COUNT_TYPE, {
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const object of page.objects) {
      const name = object.data["name"];
      const count = object.data["count"];
      if (typeof name === "string" && typeof count === "number") counts.push({ name, count });
    }
    if (page.next === undefined) break;
    cursor = page.next;
  }
  return counts.sort(
    (left, right) =>
      right.count - left.count ||
      (left.name < right.name ? -1 : left.name > right.name ? 1 : 0),
  );
}

/** A path inside the project's real root, or undefined when it leaves it. */
export function projectRelativeRule(projectPath: string, rule: string | undefined): string | undefined {
  if (rule === undefined) return undefined;
  try {
    const root = realpathSync(projectPath);
    const path = realpathSync(join(root, rule));
    const inside = relative(root, path);
    if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) return undefined;
    return readFileSync(path, "utf8").replace(/\r\n/g, "\n").trim();
  } catch {
    return undefined;
  }
}

export const FLAKY_RULE =
  "A test that failed and then passed on rerun is a bug until shown otherwise. Do not raise a timeout or add a retry inside a test to make it pass.";

/** The brief text for a flaky test record. */
export function flakyBrief(projectPath: string, record: FlakyRecord): string {
  const latest = [...record.occurrences].reverse()[0];
  const file = [...record.occurrences].reverse().find((entry) => entry.file !== undefined)?.file;
  const where =
    file === undefined
      ? "a file that is not known"
      : `\`${file}\``;
  const lines = [
    `The test \`${record.name}\` in ${where} failed and then passed on its own rerun ${record.occurrences.length} times.`,
    "",
    "It happened in:",
    ...record.occurrences.map(
      (entry) => `- ${entry.task} at ${new Date(entry.at).toISOString()}`,
    ),
  ];
  const failures = record.occurrences.filter((entry) => entry.excerpt !== "").slice(-2);
  if (failures.length === 0) lines.push("", "(no log was left to quote)");
  for (const entry of failures) {
    lines.push("", `${entry.task} at ${new Date(entry.at).toISOString()}:`, "```", entry.excerpt, "```");
  }
  const stress = latest?.stress;
  if (stress !== undefined) {
    lines.push(
      "",
      "Reproduce it:",
      "```sh",
      stress
        .replace(/\{(name|pattern)\}/g, (_whole, kind: string) =>
          shellQuote(
            kind === "name"
              ? record.name
              : `^${record.name.replace(/ > /g, " ").replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`,
          ),
        )
        .replace(/\{file\}/g, file === undefined ? "" : shellQuote(file)),
      "```",
    );
  }
  lines.push(
    "",
    "The rule for flaky tests:",
    "",
    projectRelativeRule(projectPath, latest?.rule) ?? FLAKY_RULE,
  );
  return lines.join("\n");
}

function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

export type FlakyValue = JsonValue;
