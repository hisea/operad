/**
 * The app's own updates. A release build looks at the GitHub releases of
 * operad: its address is in the app (`scripts/desktop-package.ts --release`),
 * so no call names one. Any other build asks the server it is connected to
 * (ADR 0001 D6): the server serves a signed manifest at
 * `/updates/desktop/latest.json`, on 127.0.0.1 and on its tailnet name alike.
 *
 * The app checks at its start and every `UPDATE_CHECK_MS`, and one that asks a
 * server also when it connects to one. A new build of its code (a signed
 * package, which only a server publishes) is preferred; a new whole app (its
 * native part changed) is taken when there is no package for it. What is found
 * is downloaded at once, and nsh checks its signature against the key the app
 * was built with before it is kept. Then the sidebar and the menu bar offer
 * "Restart to update"; the app never restarts or quits by itself.
 *
 * What is downloaded is also there at the next start after a quit: a package by
 * itself (nsh runs it from the next start), a whole app because `installOnQuit`
 * is called for it. A newer one found later takes the older one's place.
 */

import { messageOf } from "./host";

/** Where the server serves the manifest, under its address. */
export const UPDATE_FEED_PATH = "/updates/desktop/latest.json";
/** How often the app checks again. */
export const UPDATE_CHECK_MS = 60 * 60_000;

/**
 * A server with an empty feed (a release that publishes nothing) answers the
 * manifest with 404, which nsh rejects as `HTTP 404`: there is no update, and
 * nothing to report.
 */
function nothingPublished(error: unknown): null {
  if (/\bHTTP 404\b/.test(messageOf(error))) return null;
  throw error;
}

/** What nsh's updater (`nsh/updater`) does for the app; a test passes a fake. */
export interface UpdaterPort {
  /** A newer signed package of the app's code at `url`, or null. */
  checkForPackage(url: string): Promise<{ readonly version: string; readonly build: number } | null>;
  downloadPackage(): Promise<void>;
  restartToPackage(): Promise<void>;
  /**
   * A newer whole app at `url`, or at the address built into the app when `url`
   * is undefined, or null; `canInstall` false where the app cannot replace itself.
   */
  checkForUpdate(url: string | undefined): Promise<{ readonly version: string; readonly canInstall: boolean } | null>;
  downloadUpdate(): Promise<void>;
  /** Puts the downloaded app in place when this one quits, without restarting; a second call replaces what waits. */
  installOnQuit(): Promise<void>;
  installAndRestart(): Promise<void>;
  /** Restarts the app as it is: what waits for the quit or for the next start is there after it. */
  restartApp(): void;
}

/** The timers the checks run on; a test passes a manual clock. */
export interface UpdateClock {
  setTimeout(tick: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** What waits for a restart, the one taken last: a new build of the code or a new app, and its version. */
export type ReadyUpdate = { readonly kind: "package"; readonly version: string; readonly build: number } | { readonly kind: "app"; readonly version: string };

/** The manifest's address on a server, or undefined for an address that is not http(s). */
export function updateFeedUrl(serverUrl: string): string | undefined {
  let base: URL;
  try {
    base = new URL(serverUrl);
  } catch {
    return undefined;
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") return undefined;
  return new URL(UPDATE_FEED_PATH, base.origin).toString();
}

/**
 * Where updates come from: the server in use (its address, undefined while
 * there is none), or the address built into a release. `release` runs before
 * each look and makes sure nothing of an earlier one can be sent with it
 * (`../../app/updates.ts`); when it fails, nothing is asked.
 */
export type UpdateFrom = { readonly server: () => string | undefined } | { readonly release: () => Promise<void> };

export interface UpdateCheckerOptions {
  readonly updater: UpdaterPort;
  readonly from: UpdateFrom;
  readonly clock: UpdateClock;
  /** An update, or a newer one than before, was downloaded and checked: offer the restart. */
  readonly ready: (update: ReadyUpdate) => void;
  readonly log?: (line: string) => void;
}

/** Whether dotted version `a` is newer than `b` (`0.7.100` is newer than `0.7.99`). */
function newerVersion(a: string, b: string): boolean {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
    const difference = (left[at] ?? 0) - (right[at] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

export class UpdateChecker {
  private timer: unknown;
  private checking: Promise<void> | undefined;
  private found: ReadyUpdate | undefined;
  /** The newest package build and whole app already taken: neither is downloaded again. */
  private packageBuild: number | undefined;
  private appVersion: string | undefined;
  private started = false;

  constructor(private readonly options: UpdateCheckerOptions) {}

  /** Checks now, and again every `UPDATE_CHECK_MS`. */
  start(): void {
    if (this.started) return;
    this.started = true;
    const tick = (): void => {
      if (!this.started) return;
      this.timer = this.options.clock.setTimeout(tick, UPDATE_CHECK_MS);
      void this.check();
    };
    this.timer = this.options.clock.setTimeout(tick, UPDATE_CHECK_MS);
    void this.check();
  }

  dispose(): void {
    this.started = false;
    if (this.timer !== undefined) this.options.clock.clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** What waits for a restart, if anything. */
  ready(): ReadyUpdate | undefined {
    return this.found;
  }

  /** The app connected to a server (another one, or the same again): check it now, if it is what the app asks. */
  connected(): Promise<void> {
    return "release" in this.options.from ? Promise.resolve() : this.check();
  }

  /** Resolves when the check that runs, if any, has ended; it starts none. */
  settled(): Promise<void> {
    return this.checking ?? Promise.resolve();
  }

  /** Checks once; a check while one runs joins it. */
  check(): Promise<void> {
    this.checking ??= this.checkOnce().finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  }

  /** Restarts into what waits: the package, or the new app. */
  async restart(): Promise<void> {
    const found = this.found;
    if (found === undefined) return;
    const { updater } = this.options;
    try {
      if (found.kind === "package") await updater.restartToPackage();
      else await updater.installAndRestart();
    } catch (error) {
      // nsh refuses while a newer one is being downloaded, and has dropped the older app's file once it saw a newer
      // one. What waits is in place for the next start all the same, so a plain restart gets it.
      this.options.log?.(`update: ${messageOf(error)}`);
      updater.restartApp();
    }
  }

  private async checkOnce(): Promise<void> {
    const { updater, from } = this.options;
    try {
      if ("release" in from) {
        await from.release();
        // A release publishes whole apps only. A 404 is logged too: the line says why nothing is offered.
        await this.takeApp(await updater.checkForUpdate(undefined));
        return;
      }
      const server = from.server();
      const url = server === undefined ? undefined : updateFeedUrl(server);
      if (url === undefined) return;
      const code = await updater.checkForPackage(url).catch(nothingPublished);
      if (code === null) {
        await this.takeApp(await updater.checkForUpdate(url).catch(nothingPublished));
        return;
      }
      if (this.packageBuild !== undefined && code.build <= this.packageBuild) return;
      await updater.downloadPackage();
      this.packageBuild = code.build;
      this.offer({ kind: "package", version: code.version, build: code.build });
    } catch (error) {
      // No network, a server without updates, a manifest that does not verify, a failed download: the next
      // check tries again, and what waited before still does.
      this.options.log?.(`update: ${messageOf(error)}`);
    }
  }

  /** Downloads a whole app newer than the one already taken, and offers it. */
  private async takeApp(app: { readonly version: string; readonly canInstall: boolean } | null): Promise<void> {
    if (app === null || !app.canInstall) return;
    if (this.appVersion !== undefined && !newerVersion(app.version, this.appVersion)) return;
    await this.options.updater.downloadUpdate();
    await this.options.updater.installOnQuit();
    this.appVersion = app.version;
    this.offer({ kind: "app", version: app.version });
  }

  private offer(update: ReadyUpdate): void {
    this.found = update;
    const build = update.kind === "package" ? ` (build ${update.build})` : "";
    this.options.log?.(`update: offering ${update.kind} ${update.version}${build}`);
    this.options.ready(update);
  }
}
