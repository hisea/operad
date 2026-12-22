/**
 * The app's own updates, from the server it is connected to (ADR 0001 D6, no
 * cloud service): the server serves a signed manifest at
 * `/updates/desktop/latest.json`, on 127.0.0.1 and on its tailnet name alike.
 * The app checks at its start, when it connects to a server, and every
 * `UPDATE_CHECK_MS`. A new build of its code (a signed package) is preferred;
 * a new whole app (its native part changed) is taken when there is no package
 * for it. What is found is downloaded at once, and nsh checks its signature
 * against the key the app was built with before it is kept. Then the menu bar
 * offers "Restart to update"; nothing restarts unless the person chooses it.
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
  /** A newer whole app at `url`, or null; `canInstall` false where the app cannot replace itself. */
  checkForUpdate(url: string): Promise<{ readonly version: string; readonly canInstall: boolean } | null>;
  downloadUpdate(): Promise<void>;
  installAndRestart(): Promise<void>;
}

/** The timers the checks run on; a test passes a manual clock. */
export interface UpdateClock {
  setTimeout(tick: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** What waits for a restart: a new build of the code or a new app, and its version. */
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

export interface UpdateCheckerOptions {
  readonly updater: UpdaterPort;
  /** The address of the server in use, undefined while there is none. */
  readonly server: () => string | undefined;
  readonly clock: UpdateClock;
  /** An update was downloaded and checked: offer the restart. */
  readonly ready: (update: ReadyUpdate) => void;
  readonly log?: (line: string) => void;
}

export class UpdateChecker {
  private timer: unknown;
  private checking: Promise<void> | undefined;
  private found: ReadyUpdate | undefined;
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

  /** The app connected to a server (another one, or the same again): check it now. */
  connected(): Promise<void> {
    return this.check();
  }

  /** Resolves when the check that runs, if any, has ended; it starts none. */
  settled(): Promise<void> {
    return this.checking ?? Promise.resolve();
  }

  /** Checks once; a check while one runs, or once an update waits, does nothing more. */
  check(): Promise<void> {
    if (this.found !== undefined) return Promise.resolve();
    this.checking ??= this.checkOnce().finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  }

  /** Restarts into what waits: the package, or the new app. */
  async restart(): Promise<void> {
    const found = this.found;
    if (found === undefined) return;
    if (found.kind === "package") await this.options.updater.restartToPackage();
    else await this.options.updater.installAndRestart();
  }

  private async checkOnce(): Promise<void> {
    const server = this.options.server();
    const url = server === undefined ? undefined : updateFeedUrl(server);
    if (url === undefined) return;
    const { updater } = this.options;
    try {
      const code = await updater.checkForPackage(url).catch(nothingPublished);
      if (code !== null) {
        await updater.downloadPackage();
        this.offer({ kind: "package", version: code.version, build: code.build });
        return;
      }
      const app = await updater.checkForUpdate(url).catch(nothingPublished);
      if (app !== null && app.canInstall) {
        await updater.downloadUpdate();
        this.offer({ kind: "app", version: app.version });
      }
    } catch (error) {
      // A server without updates, a manifest that does not verify, a failed download: the next check tries again.
      this.options.log?.(`update: ${messageOf(error)}`);
    }
  }

  private offer(update: ReadyUpdate): void {
    this.found = update;
    this.options.ready(update);
  }
}
