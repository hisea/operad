/**
 * The built-in tailnet node (ADR 0002 D1, connection): an embedded Tailscale
 * node that forwards the home's HTTP interface and MCP endpoint to the
 * tailnet, off by default and switched on in `$OPERAD_HOME/tailnet.json`.
 */

import { messageOf } from "../../platform/support.ts";
import { watchFile, type FileWatchOptions } from "../../platform/watch.ts";
import type { Store } from "../../store/index.ts";
import type { TailscaleBinding } from "./binding.ts";
import type { RuntimeLogger, RuntimeOptions } from "./runtime.ts";
import { TailscaleRuntime } from "./runtime.ts";
import {
  readTailnetSettings,
  tailnetSettingsPath,
  type TailscaleSettings,
} from "./settings.ts";

export * from "./binding.ts";
export * from "./ffi.ts";
export * from "./inbox.ts";
export * from "./native.ts";
export * from "./proxy.ts";
export * from "./runtime.ts";
export * from "./settings.ts";
export * from "./status.ts";

/** What the connection module needs to start a home's tailnet node. */
export interface TailnetStartOptions {
  readonly home: string;
  readonly store: Store;
  readonly logger: RuntimeLogger;
  /** Already validated settings; read from `tailnet.json` when omitted. */
  readonly settings?: TailscaleSettings | undefined;
  readonly machine?: string | undefined;
  readonly clock?: (() => number) | undefined;
  readonly binding?: TailscaleBinding | undefined;
  readonly target: RuntimeOptions["target"];
  readonly readAuthKey?: (() => Promise<string | undefined>) | undefined;
  readonly onLog?: ((message: string) => void) | undefined;
  readonly beforeMarkerRename?: RuntimeOptions["beforeMarkerRename"];
  readonly watchOptions?: FileWatchOptions | undefined;
}

/** A running tailnet node of one home, following `tailnet.json`. */
export interface RunningTailnet {
  readonly runtime: TailscaleRuntime;
  stop(): Promise<void>;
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
      ...(options.binding === undefined ? {} : { binding: options.binding }),
      ...(options.onLog === undefined ? {} : { onLog: options.onLog }),
      ...(options.beforeMarkerRename === undefined
        ? {}
        : { beforeMarkerRename: options.beforeMarkerRename }),
    },
    settings,
  );
  let last = settings;
  let stopped = false;
  const log = options.logger;
  const unwatch = watchFile(
    tailnetSettingsPath(options.home),
    () => {
      void (async () => {
        const read = await readTailnetSettings(options.home, options.machine);
        if (stopped) return;
        if (!read.ok) {
          await log.write(`${read.message}\n`).catch(() => undefined);
          return;
        }
        if (JSON.stringify(read.settings) === JSON.stringify(last)) return;
        last = read.settings;
        await runtime.sync(last);
      })().catch((error: unknown) => {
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
    async stop() {
      if (stopped) return;
      stopped = true;
      unwatch();
      await runtime.stop();
    },
  };
}
