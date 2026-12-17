/**
 * Google Antigravity: `agy usage` prints one tab-separated line per window:
 * the model family, the window's name, the share left and when it resets.
 */

import { clampPercent, type Snapshot, type Source, type UsageWindow } from "../model.ts";

const LABELS: readonly (readonly [RegExp, string])[] = [
  [/five hour/i, "5h"],
  [/weekly/i, "7d"],
  [/daily/i, "1d"],
  [/monthly/i, "30d"],
];

function labelOf(name: string): string {
  for (const [pattern, label] of LABELS) if (pattern.test(name)) return label;
  return name.replace(/\s*limit remaining\s*$/i, "").trim();
}

/** The windows `agy usage` printed; a line it does not understand is left out. */
export function parseAgyUsage(text: string): readonly UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const line of text.split("\n")) {
    const [group, name, share, reset] = line.split("\t").map((cell) => cell.trim());
    if (group === undefined || name === undefined || share === undefined) continue;
    const match = /^(\d+(?:\.\d+)?)%$/.exec(share);
    if (match === null) continue;
    // agy reports what is left; every source here stores what is used.
    const remaining = Number(match[1]);
    const resetsAt = reset === undefined || reset.length === 0 ? Number.NaN : Date.parse(reset);
    windows.push({
      label: labelOf(name),
      group,
      usedPercent: clampPercent(100 - remaining),
      ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
    });
  }
  return windows;
}

export const agy: Source = {
  id: "agy",
  title: "Antigravity",
  available: (env) => Promise.resolve(env.runner.exists(env.agyCommand)),
  read: async (env): Promise<Snapshot> => {
    if (!env.runner.exists(env.agyCommand)) return { windows: [], error: "agy command is missing" };
    const ran = await env.runner.run([env.agyCommand, "usage"], env.timeoutMs, env.clock);
    if (!ran.ok) return { windows: [], error: `agy usage: ${ran.reason}` };
    const windows = parseAgyUsage(ran.stdout);
    if (windows.length === 0) return { windows, error: "agy usage printed no limits; is agy signed in?" };
    return { windows };
  },
};
