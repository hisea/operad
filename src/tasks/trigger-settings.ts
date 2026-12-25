/**
 * The `triggers` of a project's settings: what each one may say, and that the
 * kind it names begins a chain that may carry what came from outside. A
 * trigger that breaks this refuses the settings file, as any other setting does.
 */

import { isRecord, messageOf } from "../platform/support.ts";
import { openingChain, outsideChainProblem } from "./chain.ts";
import { ProjectSettingsError, type ProjectSettings } from "./project-settings.ts";

/** One trigger: a command run by the clock, and how a task is opened from each line it writes. */
export interface TriggerSettings {
  readonly run: string;
  readonly everyMinutes: number;
  readonly kind: string;
  readonly queue?: string | undefined;
  readonly mostPerHour: number;
  readonly off?: true | undefined;
}

export const TRIGGER_EVERY_MINUTES = { min: 1, max: 1440, default: 10 } as const;
export const TRIGGER_MOST_PER_HOUR = { min: 1, max: 60, default: 5 } as const;
export const TRIGGER_NAME = /^[a-z0-9-]{1,64}$/;

const KEYS = new Set(["run", "everyMinutes", "kind", "queue", "mostPerHour", "off"]);

function fail(field: string, detail: string): never {
  throw new ProjectSettingsError(field, detail);
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) fail(field, "must be a non-empty string");
  return value;
}

function whole(value: unknown, field: string, range: { readonly min: number; readonly max: number; readonly default: number }): number {
  if (value === undefined) return range.default;
  if (typeof value !== "number" || !Number.isInteger(value) || value < range.min || value > range.max) {
    fail(field, `must be a whole number from ${range.min} to ${range.max}`);
  }
  return value;
}

function triggerOf(name: string, raw: unknown, settings: ProjectSettings): TriggerSettings {
  const at = `triggers.${name}`;
  if (!TRIGGER_NAME.test(name)) fail(at, "a trigger's name is small letters, digits and -, at most 64");
  if (!isRecord(raw)) fail(at, "must be an object");
  for (const key of Object.keys(raw)) {
    if (!KEYS.has(key)) fail(`${at}.${key}`, "is not a trigger setting");
  }
  if (settings.kinds === undefined) fail(at, "a project with no kinds can have no trigger");
  const run = text(raw["run"], `${at}.run`);
  const kind = text(raw["kind"], `${at}.kind`);
  const queue = raw["queue"] === undefined ? undefined : text(raw["queue"], `${at}.queue`);
  if (queue !== undefined && (settings.queues[queue]?.agents.length ?? 0) === 0) {
    fail(`${at}.queue`, `"${queue}" is not one of the project's queues with agents`);
  }
  if (raw["off"] !== undefined && typeof raw["off"] !== "boolean") fail(`${at}.off`, "must be true or false");
  let problem: string | undefined;
  try {
    problem = outsideChainProblem(openingChain(settings, kind, queue ?? settings.defaultQueue));
  } catch (error) {
    problem = messageOf(error);
  }
  if (problem !== undefined) fail(`${at}.kind`, problem);
  return {
    run,
    kind,
    everyMinutes: whole(raw["everyMinutes"], `${at}.everyMinutes`, TRIGGER_EVERY_MINUTES),
    mostPerHour: whole(raw["mostPerHour"], `${at}.mostPerHour`, TRIGGER_MOST_PER_HOUR),
    ...(queue === undefined ? {} : { queue }),
    ...(raw["off"] === true ? { off: true as const } : {}),
  };
}

/** Reads `triggers`; `settings` is the rest of the file, already checked. */
export function triggersOf(
  raw: unknown,
  settings: ProjectSettings,
): Readonly<Record<string, TriggerSettings>> | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) fail("triggers", "must be an object");
  return Object.fromEntries(Object.entries(raw).map(([name, value]) => [name, triggerOf(name, value, settings)]));
}
