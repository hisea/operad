/**
 * The home's running tailnet node and its switch: follows `tailnet.json`,
 * turns the node on and off through the settings route, and logs it out.
 */

import { existsSync } from "node:fs";
import { messageOf } from "../../platform/support.ts";
import { watchFile, type FileWatchOptions } from "../../platform/watch.ts";
import type { Store } from "../../store/index.ts";
import type { TailscaleBinding } from "./binding.ts";
import { findLibraryPath } from "./ffi.ts";
import { tailnetReport, type TailnetStatusView } from "./report.ts";
import type { RuntimeLogger, RuntimeOptions } from "./runtime.ts";
import { TailscaleRuntime } from "./runtime.ts";
import {
  readTailnetSettings,
  TailnetSettingsError,
  tailnetSettingsPath,
  writeTailnetEnabled,
  type TailscaleSettings,
} from "./settings.ts";
import { NODE_ID, NODE_TYPE, nodeDataOf } from "./status.ts";

/** What the connection module needs to start a home's tailnet node. */
export interface TailnetStartOptions {
  readonly home: string;
  readonly store: Store;
  readonly logger: RuntimeLogger;
  /** Already validated settings; read from `tailnet.json` when omitted. */
  readonly settings?: TailscaleSettings | undefined;
  readonly machine?: string | undefined;
  readonly clock?: (() => number) | undefined;
  /** The timers a node that is not settled yet is read again on. */
  readonly timers?: RuntimeOptions["timers"];
  readonly binding?: TailscaleBinding | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly library?: (() => string | undefined) | undefined;
  readonly tailnetLibrary?: (() => string | undefined) | undefined;
  readonly target: RuntimeOptions["target"];
  readonly readAuthKey?: (() => Promise<string | undefined>) | undefined;
  readonly onLog?: ((message: string) => void) | undefined;
  readonly beforeMarkerRename?: RuntimeOptions["beforeMarkerRename"];
  readonly watchOptions?: FileWatchOptions | undefined;
}

/** The switch and answers the settings route uses. */
export interface TailnetControl {
  status(): Promise<TailnetStatusView>;
  setEnabled(enabled: boolean): Promise<TailnetStatusView>;
  logOut(): Promise<TailnetStatusView>;
}

/** A running tailnet node of one home, following `tailnet.json`. */
export interface RunningTailnet extends TailnetControl {
  readonly runtime: TailscaleRuntime;
  stop(): Promise<void>;
}

function sameSettings(left: TailscaleSettings, right: TailscaleSettings): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Starts the home's tailnet node, off unless its settings say on. */
export async function startTailnet(options: TailnetStartOptions): Promise<RunningTailnet> {
  let settings: TailscaleSettings;
  if (options.settings !== undefined) {
    settings = options.settings;
  } else {
    const read = await readTailnetSettings(options.home, options.machine);
    if (!read.ok) throw new Error(read.message);
    settings = read.settings;
  }
  const runtime = new TailscaleRuntime(
    {
      home: options.home,
      store: options.store,
      logger: options.logger,
      target: options.target,
      readAuthKey: options.readAuthKey ?? (async () => undefined),
      ...(options.machine === undefined ? {} : { machine: options.machine }),
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      ...(options.timers === undefined ? {} : { timers: options.timers }),
      ...(options.binding === undefined ? {} : { binding: options.binding }),
      ...(options.onLog === undefined ? {} : { onLog: options.onLog }),
      ...(options.beforeMarkerRename === undefined
        ? {}
        : { beforeMarkerRename: options.beforeMarkerRename }),
    },
    settings,
  );
  const platform = options.platform ?? process.platform;
  const library =
    options.library ??
    options.tailnetLibrary ??
    (options.binding !== undefined ? () => "injected" : findLibraryPath);
  let last = settings;
  let stopped = false;
  let serial: Promise<unknown> = Promise.resolve();
  const queue = <T>(work: () => Promise<T>): Promise<T> => {
    const run = serial.then(work, work);
    serial = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const log = options.logger;
  const runningEnabled = (): boolean => {
    const stored = options.store.get(NODE_TYPE, NODE_ID);
    return stored === undefined ? runtime.data().enabled : nodeDataOf(stored.data).enabled;
  };
  const view = async (includeLoginUrl: boolean): Promise<TailnetStatusView> => {
    const read = await readTailnetSettings(options.home, options.machine);
    const stored = options.store.get(NODE_TYPE, NODE_ID);
    const data = stored === undefined ? runtime.data() : nodeDataOf(stored.data);
    const report = tailnetReport({ read, data, platform, library });
    const shown = report.view;
    if (includeLoginUrl) return shown;
    return {
      enabled: shown.enabled,
      state: shown.state,
      ...(shown.hostname === undefined ? {} : { hostname: shown.hostname }),
      ...(shown.address === undefined ? {} : { address: shown.address }),
      ...(shown.note === undefined ? {} : { note: shown.note }),
    };
  };
  const follow = async (): Promise<void> => {
    if (stopped) return;
    const read = await readTailnetSettings(options.home, options.machine);
    if (stopped) return;
    if (!read.ok) {
      await log.write(`${read.message}\n`).catch(() => undefined);
      return;
    }
    if (sameSettings(read.settings, last) && runningEnabled() === read.settings.enabled) return;
    last = read.settings;
    await runtime.sync(last, { backgroundLogin: true });
  };
  const unwatch = watchFile(
    tailnetSettingsPath(options.home),
    () => {
      void queue(follow).catch((error: unknown) => {
        void log
          .write(`tailnet: could not follow the settings: ${messageOf(error)}\n`)
          .catch(() => undefined);
      });
    },
    options.watchOptions,
  );
  try {
    await runtime.start();
  } catch (error) {
    unwatch();
    throw error;
  }
  return {
    runtime,
    status: async () => await queue(() => view(true)),
    setEnabled: async (enabled) =>
      await queue(async () => {
        const read = await readTailnetSettings(options.home, options.machine);
        if (!read.ok) throw new TailnetSettingsError(read.message);
        const missing = !existsSync(tailnetSettingsPath(options.home));
        const running = runningEnabled();
        if (read.settings.enabled === enabled && running === enabled && !missing) return await view(false);
        const written = await writeTailnetEnabled(options.home, enabled, options.machine);
        if (!written.ok) throw new TailnetSettingsError(written.message);
        last = written.settings;
        if (read.settings.enabled !== enabled || running !== enabled) {
          await runtime.sync(last, { retry: true, backgroundLogin: true });
        }
        return await view(false);
      }),
    logOut: async () =>
      await queue(async () => {
        const read = await readTailnetSettings(options.home, options.machine);
        if (!read.ok) throw new TailnetSettingsError(read.message);
        await runtime.logout();
        const written = await writeTailnetEnabled(options.home, false, options.machine);
        if (!written.ok) throw new TailnetSettingsError(written.message);
        last = written.settings;
        return await view(false);
      }),
    async stop() {
      if (stopped) return;
      stopped = true;
      unwatch();
      await runtime.stop();
    },
  };
}
