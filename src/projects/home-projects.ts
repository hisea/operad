/** The projects of a home: `projects.json`, name to repository folder. */

import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isMissingFile, isRecord, messageOf } from "../platform/support.ts";

export const HOME_PROJECTS_FILE = "projects.json";

/** The object that stands for the list of served projects: a fact about it says the list changed. */
export const SERVED_PROJECTS_OBJECT_TYPE = "served-projects";

/** The fact the server stores when it takes up a changed `projects.json`, so the apps read the projects again. */
export function servedProjectsFact(): { readonly kind: string; readonly payload: Record<string, never>; readonly cause: string; readonly object: { readonly type: string; readonly id: string } } {
  return {
    kind: "projects:served-changed",
    payload: {},
    cause: "projects:served-changed",
    object: { type: SERVED_PROJECTS_OBJECT_TYPE, id: "list" },
  };
}

export interface HomeProject {
  readonly id: string;
  /** The absolute repository folder. */
  readonly path: string;
}

export type HomeProjectsRead =
  | { readonly ok: true; readonly projects: readonly HomeProject[] }
  | { readonly ok: false; readonly projects: readonly HomeProject[]; readonly message: string };

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const homeProjectsPath = (home: string): string => join(home, HOME_PROJECTS_FILE);

/** Reads and validates the file; a missing file is no projects, a broken one is reported. */
export async function readHomeProjects(home: string): Promise<HomeProjectsRead> {
  const path = homeProjectsPath(home);
  const fail = (message: string): HomeProjectsRead => ({
    ok: false,
    projects: [],
    message: `${path} ${message}`,
  });
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, projects: [] };
    return fail(`cannot be read: ${messageOf(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return fail(`is not valid JSON: ${messageOf(error)}`);
  }
  if (!isRecord(raw)) return fail("must be a JSON object");
  for (const key of Object.keys(raw)) if (key !== "projects") return fail(`has unknown field "${key}"`);
  const entries = raw["projects"];
  if (entries === undefined) return { ok: true, projects: [] };
  if (!isRecord(entries)) return fail("projects must be an object");
  const projects: HomeProject[] = [];
  for (const [id, entry] of Object.entries(entries)) {
    if (!NAME.test(id)) return fail(`has a project name "${id}" that is not letters, digits, . _ -`);
    if (!isRecord(entry)) return fail(`project ${id} must be an object`);
    for (const key of Object.keys(entry)) {
      if (key !== "path") return fail(`project ${id} has unknown field "${key}"`);
    }
    const folder = entry["path"];
    if (typeof folder !== "string" || folder.length === 0) return fail(`project ${id} needs a path`);
    projects.push({ id, path: resolve(home, folder) });
  }
  return { ok: true, projects };
}
