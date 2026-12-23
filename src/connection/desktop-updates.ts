/**
 * The desktop app's updates, served by this server with no cloud service
 * between (ADR 0001 D6, ADR 0002 D10). The feed folder
 * (`$OPERAD_HOME/updates/desktop/feed`) holds the signed manifest
 * (`latest.json` and its `.sig`), the newest whole app's archive and the newest
 * signed code package; `GET /updates/desktop/<file>` serves them on every
 * address the server listens on, without a token: the app's updater sends
 * none, and it checks every file against the key it was built with.
 *
 * The feed is written after merges: when `$OPERAD_HOME/desktop-updates.json`
 * names a project (schema `desktop-updates.schema.json`) and the updater key
 * is in `$OPERAD_HOME/secrets/desktop-updater.secret`, each merge (and each
 * start of the server) runs this server's `scripts/desktop-publish.ts` on that
 * project's main branch, one run at a time, in its own process group. The
 * script publishes nothing when nothing under `desktop/` changed.
 */

import { appendFile, stat, writeFile } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { runLine, type LineOutcome } from "../platform/index.ts";
import { messageOf } from "../platform/support.ts";
import { shellQuote } from "../projects/commands.ts";
import type { Store } from "../store/index.ts";
import { SOURCE_ROOT } from "./node-version.ts";
import { packagedServer } from "../platform/packaged.ts";
import { readSettingsObject } from "./settings-file.ts";

/** Where the app's updater asks: `/updates/desktop/latest.json`. */
export const DESKTOP_UPDATES_PATH = "/updates/desktop/";
export const DESKTOP_UPDATES_SETTINGS_FILE = "desktop-updates.json";
/** The updater's secret key, made by `nsh keygen` (its `.pub` beside it). */
export const DESKTOP_UPDATER_KEY = join("secrets", "desktop-updater.secret");
/** The cause of the fact a merge writes (`src/tasks/tasks.ts`). */
const MERGED_CAUSE = "tasks:merged";

/** The JSON Schema of the settings (also shipped as `desktop-updates.schema.json`). */
export const DESKTOP_UPDATES_SETTINGS = {
  type: "object",
  properties: {
    $schema: { type: "string" },
    project: {
      type: "string",
      minLength: 1,
      description: "The project whose main branch the desktop app is built from: this repository's name in projects.json.",
    },
    sign: {
      type: "string",
      minLength: 1,
      description: "The code signing identity, \"Developer ID Application: …\", or - to sign ad hoc.",
    },
  },
  required: ["project", "sign"],
  additionalProperties: false,
};

export function desktopUpdatesFolder(home: string): string {
  return join(home, "updates", "desktop");
}

export function desktopFeedFolder(home: string): string {
  return join(desktopUpdatesFolder(home), "feed");
}

/** A file name the feed may hold: no folder, no `..`, nothing hidden. */
const FEED_FILE = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

function contentType(file: string): string {
  if (file.endsWith(".json")) return "application/json";
  if (file.endsWith(".tar.gz")) return "application/gzip";
  return "application/octet-stream";
}

/** Whether a request is for the desktop app's updates. */
export function isDesktopUpdatePath(pathname: string): boolean {
  return pathname.startsWith(DESKTOP_UPDATES_PATH);
}

/** A feed file's name from its escaped form in a path; undefined when the escapes are malformed. */
function feedFileName(escaped: string): string | undefined {
  try {
    return decodeURIComponent(escaped);
  } catch (error) {
    if (error instanceof URIError) return undefined;
    throw error;
  }
}

/** Answers `GET` or `HEAD /updates/desktop/<file>` from the feed folder. */
export async function answerDesktopUpdate(home: string, request: Request): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const name = feedFileName(new URL(request.url).pathname.slice(DESKTOP_UPDATES_PATH.length));
  if (name === undefined || !FEED_FILE.test(name) || name.includes("..")) return new Response("not found", { status: 404 });
  const path = join(desktopFeedFolder(home), name);
  try {
    if (!(await stat(path)).isFile()) return new Response("not found", { status: 404 });
  } catch {
    return new Response("not found", { status: 404 });
  }
  // The manifest changes with each publication; the archives and packages are named by version and build.
  const cache = name.startsWith("latest.json") ? "no-store" : "public, max-age=31536000, immutable";
  return new Response(request.method === "HEAD" ? null : Bun.file(path), {
    headers: { "content-type": contentType(name), "cache-control": cache },
  });
}

export interface DesktopUpdatesSettings {
  readonly project: string;
  readonly sign: string;
}

export type DesktopUpdatesSettingsRead =
  | { readonly ok: true; readonly settings: DesktopUpdatesSettings | undefined }
  | { readonly ok: false; readonly message: string };

/** Reads `desktop-updates.json`; a missing file turns publishing off. */
export async function readDesktopUpdatesSettings(home: string): Promise<DesktopUpdatesSettingsRead> {
  const path = join(home, DESKTOP_UPDATES_SETTINGS_FILE);
  const invalid = (detail: string): DesktopUpdatesSettingsRead => ({ ok: false, message: `the desktop updates file "${path}" ${detail}` });
  const raw = await readSettingsObject(path, ["project", "sign", "$schema"]);
  if (raw === undefined) return { ok: true, settings: undefined };
  if (typeof raw === "string") return invalid(raw);
  const { project, sign } = raw;
  if (typeof project !== "string" || project.trim() === "") return invalid("needs project, a project's name");
  if (typeof sign !== "string" || sign.trim() === "") return invalid("needs sign, a code signing identity or -");
  return { ok: true, settings: { project: project.trim(), sign: sign.trim() } };
}

/** A project the server serves, as the publisher needs it. */
export interface PublishedProject {
  readonly id: string;
  readonly projectPath: string;
  readonly mainBranch: string;
}

/** Runs one shell line, its output written to `log`; resolves with how it ended. */
export type PublishRun = (line: string, cwd: string, log: string, signal: AbortSignal) => Promise<LineOutcome | { readonly exitCode: number | null }>;

export interface DesktopPublisherOptions {
  readonly home: string;
  readonly store: Pick<Store, "watch">;
  readonly projects: () => readonly PublishedProject[];
  readonly log: (line: string) => void;
  /** The folder of the server's own code; one the desktop app carries publishes nothing. */
  readonly root?: string | undefined;
  /** The publish script; this server's own by default. */
  readonly script?: string | undefined;
  /** How a line runs; a process group of its own by default. */
  readonly run?: PublishRun | undefined;
}

export interface DesktopPublisher {
  /** Runs the script once more after what runs now (a merge, a start). */
  request(): void;
  /** Resolves when no run is going or waiting. */
  idle(): Promise<void>;
  /** Stops watching merges and stops a run that is going. */
  close(): void;
}

const realRun: PublishRun = async (line, cwd, log, signal) =>
  await runLine({
    line,
    cwd,
    signal,
    logger: {
      path: log,
      write: async (text) => {
        await appendFile(log, text);
        return text;
      },
    },
  });

/** The shell line that publishes a project's main branch. */
export function publishLine(options: { readonly script: string; readonly home: string; readonly project: PublishedProject; readonly sign: string }): string {
  const folder = desktopUpdatesFolder(options.home);
  return [
    process.execPath,
    options.script,
    "--repo", options.project.projectPath,
    "--commit", options.project.mainBranch,
    "--feed", join(folder, "feed"),
    "--work", join(folder, "work"),
    "--key", join(options.home, DESKTOP_UPDATER_KEY),
    "--sign", options.sign,
  ].map(shellQuote).join(" ");
}

/** Watches merges and publishes the desktop app's update after each, one run at a time. */
export function openDesktopPublisher(options: DesktopPublisherOptions): DesktopPublisher {
  const run = options.run ?? realRun;
  const script = options.script ?? join(SOURCE_ROOT, "scripts", "desktop-publish.ts");
  const stop = new AbortController();
  let going: Promise<void> | undefined;
  let again = false;
  let warned: string | undefined;

  const warnOnce = (line: string): void => {
    if (warned === line) return;
    warned = line;
    options.log(`desktop updates: ${line}`);
  };

  const once = async (): Promise<void> => {
    const read = await readDesktopUpdatesSettings(options.home);
    if (!read.ok) return warnOnce(read.message);
    const settings = read.settings;
    if (settings === undefined) return;
    // The server a release of the app carries has no publish script, and a person's server publishes no app.
    if (packagedServer(options.root ?? SOURCE_ROOT) !== undefined) return warnOnce("this server came with the desktop app and publishes no updates of it");
    const project = options.projects().find((one) => one.id === settings.project);
    if (project === undefined) return warnOnce(`no project is named "${settings.project}"`);
    const key = join(options.home, DESKTOP_UPDATER_KEY);
    try {
      await stat(key);
    } catch {
      return warnOnce(`there is no updater key at ${key}`);
    }
    warned = undefined;
    const logs = join(options.home, "logs", project.id);
    mkdirSync(logs, { recursive: true });
    const log = join(logs, "desktop-updates.log");
    // One run's output: the log of the last run only.
    await writeFile(log, "");
    const ended = await run(publishLine({ script, home: options.home, project, sign: settings.sign }), project.projectPath, log, stop.signal);
    if (ended.exitCode !== 0 && !stop.signal.aborted) options.log(`desktop updates: publishing failed (exit ${String(ended.exitCode)}); log: ${log}`);
  };

  const loop = async (): Promise<void> => {
    while (again && !stop.signal.aborted) {
      again = false;
      try {
        await once();
      } catch (error) {
        options.log(`desktop updates: ${messageOf(error)}`);
      }
    }
    going = undefined;
  };

  const request = (): void => {
    if (stop.signal.aborted) return;
    again = true;
    going ??= loop();
  };

  const unwatch = options.store.watch((fact) => {
    if (fact.cause === MERGED_CAUSE) request();
  });

  return {
    request,
    idle: async () => {
      while (going !== undefined) await going;
    },
    close: () => {
      unwatch();
      stop.abort();
    },
  };
}
