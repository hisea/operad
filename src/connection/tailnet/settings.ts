/** The home's tailnet settings, in `$OPERAD_HOME/tailnet.json` (schema in `tailnet.schema.json`). */

import { readFile } from "node:fs/promises";
import { hostname as machineHostname } from "node:os";
import { join } from "node:path";
import { writeJsonAtomic } from "../../platform/atomic-write.ts";
import { isMissingFile, isRecord, messageOf } from "../../platform/support.ts";
import type { JsonValue } from "../../store/index.ts";

/** The file name of the tailnet settings under the operad home. */
export const TAILNET_SETTINGS_FILE = "tailnet.json";

/** The JSON Schema of the tailnet settings (also shipped as `tailnet.schema.json`). */
export const TAILSCALE_SETTINGS = {
  type: "object",
  properties: {
    enabled: {
      type: "boolean",
      title: "On",
      default: false,
      description: "Whether the tailnet node runs while serve runs.",
    },
    hostname: {
      type: "string",
      title: "Hostname",
      default: "",
      description: "The name this node asks the tailnet for. Empty uses operad-<machine name>.",
    },
    controlUrl: {
      type: "string",
      title: "Control server",
      default: "",
      description: "A Headscale control server. Empty uses Tailscale's own control server.",
    },
    allowUsers: {
      type: "array",
      title: "Other tailnet users",
      items: { type: "string", minLength: 1 },
      default: [],
      description:
        "Tailnet users, by login name or user id, and tags whose devices may reach serve besides the owner's own.",
    },
  },
  additionalProperties: false,
};

/** The file of the tailnet settings in an operad home. */
export function tailnetSettingsPath(home: string): string {
  return join(home, TAILNET_SETTINGS_FILE);
}

/** The settings as the node reads them, with every default filled. */
export interface TailscaleSettings {
  readonly enabled: boolean;
  readonly hostname: string;
  readonly controlUrl: string | undefined;
  readonly allowUsers: readonly string[];
}

/** What reading the home's tailnet settings returned. */
export type TailnetSettingsRead =
  | { readonly ok: true; readonly settings: TailscaleSettings }
  | { readonly ok: false; readonly settings: TailscaleSettings; readonly message: string };

/** The machine name without its domain, safe to use as a tailnet hostname. */
export function machineName(hostname: string = machineHostname()): string {
  const first = hostname.split(".")[0] ?? "";
  const clean = first.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return clean.length > 0 ? clean : "machine";
}

/** The hostname a node uses when its setting is empty. */
export function defaultHostname(hostname: string = machineHostname()): string {
  return `operad-${machineName(hostname)}`;
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Reads a validated settings object; an empty setting takes its default. */
export function tailscaleSettings(
  settings: Readonly<Record<string, JsonValue>>,
  machine: string = machineHostname(),
): TailscaleSettings {
  const users = Array.isArray(settings.allowUsers)
    ? settings.allowUsers
        .map((value) => text(value))
        .filter((value): value is string => value !== undefined)
    : [];
  return {
    enabled: settings.enabled === true,
    hostname: text(settings.hostname) ?? defaultHostname(machine),
    controlUrl: text(settings.controlUrl),
    allowUsers: [...new Set(users)],
  };
}

function invalid(path: string, detail: string): TailnetSettingsRead {
  return {
    ok: false,
    settings: tailscaleSettings({}),
    message: `the tailnet settings file "${path}" ${detail}`,
  };
}

/**
 * Reads and validates `$OPERAD_HOME/tailnet.json`. A missing file is the
 * default (off) settings; an unreadable or invalid file is reported.
 */
export async function readTailnetSettings(
  home: string,
  machine: string = machineHostname(),
): Promise<TailnetSettingsRead> {
  const path = tailnetSettingsPath(home);
  let rawText: string;
  try {
    rawText = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, settings: tailscaleSettings({}, machine) };
    return invalid(path, `cannot be read: ${messageOf(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch (error) {
    return invalid(path, `is not valid JSON: ${messageOf(error)}`);
  }
  if (!isRecord(raw)) return invalid(path, "must be a JSON object");
  for (const key of Object.keys(raw)) {
    if (key !== "enabled" && key !== "hostname" && key !== "controlUrl" && key !== "allowUsers") {
      return invalid(path, `has unknown field "${key}"`);
    }
  }
  if (raw["enabled"] !== undefined && typeof raw["enabled"] !== "boolean") {
    return invalid(path, "enabled must be true or false");
  }
  if (raw["hostname"] !== undefined && typeof raw["hostname"] !== "string") {
    return invalid(path, "hostname must be a string");
  }
  if (raw["controlUrl"] !== undefined && typeof raw["controlUrl"] !== "string") {
    return invalid(path, "controlUrl must be a string");
  }
  if (raw["allowUsers"] !== undefined) {
    if (!Array.isArray(raw["allowUsers"])) return invalid(path, "allowUsers must be a list");
    for (const [index, value] of raw["allowUsers"].entries()) {
      if (typeof value !== "string" || value.length === 0) {
        return invalid(path, `allowUsers[${index}] must be a non-empty string`);
      }
    }
  }
  return { ok: true, settings: tailscaleSettings(raw as Readonly<Record<string, JsonValue>>, machine) };
}

/** Why a settings edit was refused, with the reader's own line. */
export class TailnetSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TailnetSettingsError";
  }
}

/**
 * Sets `enabled` in `$OPERAD_HOME/tailnet.json`, keeping the file's other
 * fields and replacing the file whole. An invalid file is refused and left
 * untouched.
 */
export async function writeTailnetEnabled(
  home: string,
  enabled: boolean,
  machine: string = machineHostname(),
): Promise<TailnetSettingsRead> {
  const path = tailnetSettingsPath(home);
  const read = await readTailnetSettings(home, machine);
  if (!read.ok) return read;
  let raw: Record<string, JsonValue> = {};
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    if (isRecord(parsed)) raw = parsed as Record<string, JsonValue>;
  } catch (error) {
    if (!isMissingFile(error)) {
      return invalid(path, `cannot be read: ${messageOf(error)}`);
    }
  }
  const next: Record<string, JsonValue> = { ...raw, enabled };
  await writeJsonAtomic(path, next);
  return { ok: true, settings: tailscaleSettings(next, machine) };
}
