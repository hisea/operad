/** One test's folder for a stand-in program: what tells it its play, and what it recorded. */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { endEnvCarriers, restoreEnv, setEnv, tempRoot } from "./support.ts";

export type Recorded = Readonly<Record<string, unknown>>;

const roots: string[] = [];

/** Ends every process a test of this file started, and restores the environment. */
export async function cleanStandInRoots(): Promise<void> {
  for (const root of roots.splice(0)) await endEnvCarriers("OPERAD_TEST_ROOT", root);
  restoreEnv();
}

/** A folder whose processes `cleanStandInRoots` ends, with an empty `home` in it. */
export async function standInRoot(): Promise<string> {
  const root = await tempRoot();
  roots.push(root);
  setEnv("OPERAD_TEST_ROOT", root);
  mkdirSync(join(root, "home"));
  return root;
}

/** The lines a stand-in recorded, one JSON value each. */
export function recordedIn(root: string): readonly Recorded[] {
  const path = join(root, "record");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Recorded);
}

/** The methods it was asked, in order. */
export function methodsIn(root: string): readonly string[] {
  return recordedIn(root).flatMap((line) => (typeof line["method"] === "string" ? [line["method"]] : []));
}

/** The parameters of each request `method` it was sent. */
export function paramsIn(root: string, method: string): readonly Recorded[] {
  return recordedIn(root)
    .filter((line) => line["method"] === method)
    .map((line) => (line["params"] ?? {}) as Recorded);
}

/** Tells the stand-in of `prefix` its play and its files, by the environment it reads. */
export async function standIn(prefix: string, mode: string, vars: Readonly<Record<string, string>> = {}) {
  const root = await standInRoot();
  const marker = join(root, "marker");
  const release = join(root, "release");
  setEnv(`${prefix}_MODE`, mode);
  setEnv(`${prefix}_RECORD`, join(root, "record"));
  setEnv(`${prefix}_MARKER`, marker);
  setEnv(`${prefix}_RELEASE`, release);
  for (const [name, value] of Object.entries(vars)) setEnv(name, value);
  return {
    root,
    marker,
    release,
    sent: () => recordedIn(root),
    methods: () => methodsIn(root),
    paramsOf: (method: string) => paramsIn(root, method),
    /** The record of the line `agy` and `grok` write of how they were started. */
    started: () => recordedIn(root).find((line) => line["type"] === "start"),
    /** What the client answered each permission request with. */
    decisions: () => recordedIn(root).flatMap((line) => (line["type"] === "decision" ? [line["choice"]] : [])),
  };
}
