/**
 * The tailnet node's state as both `operad doctor` and the settings route
 * word it, so the two never drift apart.
 */

import {
  libraryMissingMessage,
  tailscaleIsSupported,
  unsupportedPlatformMessage,
} from "./ffi.ts";
import type { TailnetSettingsRead } from "./settings.ts";
import type { NodeData, NodeState } from "./status.ts";

/** What the settings route shows for the tailnet node. */
export interface TailnetStatusView {
  readonly enabled: boolean;
  readonly state: NodeState;
  readonly loginUrl?: string | undefined;
  readonly hostname?: string | undefined;
  readonly address?: string | undefined;
  readonly note?: string | undefined;
}

/** The doctor's line and the route's view for the same node state. */
export interface TailnetReport {
  readonly ok: boolean;
  readonly detail: string;
  readonly view: TailnetStatusView;
}

export interface TailnetReportInput {
  readonly read: TailnetSettingsRead;
  readonly data: NodeData;
  readonly platform: NodeJS.Platform;
  readonly library: () => string | undefined;
}

/** The one line `operad doctor` gives and the settings route shows when the node cannot run. */
export function tailnetReport(input: TailnetReportInput): TailnetReport {
  const { read, data, platform, library } = input;
  if (!read.ok) {
    return {
      ok: false,
      detail: read.message,
      view: {
        enabled: data.enabled,
        state: data.state,
        note: read.message,
      },
    };
  }
  const enabled = read.settings.enabled;
  if (!tailscaleIsSupported(platform)) {
    const name = platform === "win32" ? "Windows" : platform;
    const detail = enabled
      ? `on, but not available on ${name} yet; it runs on macOS and Linux`
      : `not available on ${name} yet; it runs on macOS and Linux`;
    return {
      ok: !enabled,
      detail,
      view: { enabled, state: "stopped", note: detail },
    };
  }
  if (data.state === "needs login") {
    return {
      ok: true,
      detail: "waiting for login",
      view: {
        enabled,
        state: "needs login",
        ...(data.authUrl === undefined ? {} : { loginUrl: data.authUrl }),
      },
    };
  }
  if (data.state === "running") {
    const address = data.selfAddress ?? data.selfName ?? data.url;
    return {
      ok: true,
      detail: address === undefined ? "connected" : `connected, ${address}`,
      view: {
        enabled,
        state: "running",
        ...(data.hostname === undefined ? {} : { hostname: data.hostname }),
        ...(data.selfAddress === undefined ? {} : { address: data.selfAddress }),
      },
    };
  }
  if (library() === undefined) {
    const detail = `off; ${libraryMissingMessage(platform)}`;
    return {
      ok: true,
      detail,
      view: { enabled, state: "stopped", note: detail },
    };
  }
  if (data.note !== undefined) {
    const missingLibrary = `off; ${libraryMissingMessage(platform)}`;
    const detail =
      data.note === missingLibrary || data.note === `the node did not start: ${libraryMissingMessage(platform)}`
        ? missingLibrary
        : data.note;
    return {
      ok: !(enabled && data.note !== undefined),
      detail,
      view: { enabled, state: "stopped", note: detail },
    };
  }
  return {
    ok: true,
    detail: "off",
    view: { enabled, state: "stopped" },
  };
}
