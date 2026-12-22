/**
 * Says where the CPU time of a `.cpuprofile` written by `running.ts --profile`
 * went, for a stretch of the run. Bun gives a sample the whole time since the
 * one before, so a sample after an idle wait looks like seconds of work; here
 * a sample counts for at most two of the profile's 1 ms intervals.
 *
 * It prints the functions with the most time of their own, and the functions
 * of this repository with the most time in them and all they call.
 *
 * Run: bun scripts/measure/profile.ts <file.cpuprofile> [--last <seconds>] [--skip-end <seconds>]
 */

import { REPO_ROOT, isRecord, round } from "./lib.ts";

const SAMPLE_CAP_US = 2_000;
const ROWS = 40;

interface Frame {
  readonly name: string;
  readonly parent: number | undefined;
  readonly own: boolean;
}

function argument(name: string): number | undefined {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : Number(process.argv[at + 1]);
}

function numbers(value: unknown, label: string): readonly number[] {
  if (!Array.isArray(value)) throw new Error(`the profile has no ${label}`);
  return value.map(Number);
}

function framesOf(nodes: unknown): Map<number, Frame> {
  if (!Array.isArray(nodes)) throw new Error("the profile has no nodes");
  const parents = new Map<number, number>();
  for (const node of nodes) {
    if (!isRecord(node) || !Array.isArray(node["children"])) continue;
    for (const child of node["children"]) parents.set(Number(child), Number(node["id"]));
  }
  const frames = new Map<number, Frame>();
  for (const node of nodes) {
    if (!isRecord(node) || !isRecord(node["callFrame"])) continue;
    const { functionName, url, lineNumber } = node["callFrame"];
    const path = String(url).replace("file://", "");
    const own = path.startsWith(REPO_ROOT) && !path.includes("/node_modules/");
    const place = own ? ` ${path.slice(REPO_ROOT.length + 1)}` : path === "" ? "" : ` ${path}:${String(lineNumber)}`;
    frames.set(Number(node["id"]), {
      name: `${String(functionName) || "(anonymous)"}${place}`,
      parent: parents.get(Number(node["id"])),
      own,
    });
  }
  return frames;
}

function table(title: string, times: ReadonlyMap<string, number>, total: number): void {
  process.stdout.write(`\n${title}\n`);
  for (const [name, us] of [...times].sort((left, right) => right[1] - left[1]).slice(0, ROWS)) {
    process.stdout.write(`${String(round(us / 1000, 0)).padStart(7)} ms ${String(round((100 * us) / total, 1)).padStart(5)}%  ${name}\n`);
  }
}

const file = process.argv[2];
if (file === undefined) throw new Error("usage: bun scripts/measure/profile.ts <file.cpuprofile> [--last <seconds>] [--skip-end <seconds>]");
const profile: unknown = await Bun.file(file).json();
if (!isRecord(profile)) throw new Error("the file is not a CPU profile");
const frames = framesOf(profile["nodes"]);
const samples = numbers(profile["samples"], "samples");
const deltas = numbers(profile["timeDeltas"], "timeDeltas");
const end = deltas.reduce((sum, delta) => sum + delta, 0) - (argument("--skip-end") ?? 0) * 1e6;
const last = argument("--last");
const from = last === undefined ? 0 : end - last * 1e6;

const self = new Map<string, number>();
const within = new Map<string, number>();
let at = 0;
let total = 0;
samples.forEach((sample, index) => {
  const delta = deltas[index] ?? 0;
  at += delta;
  if (at < from || at > end) return;
  const spent = Math.min(delta, SAMPLE_CAP_US);
  total += spent;
  let frame = frames.get(sample);
  if (frame !== undefined) self.set(frame.name, (self.get(frame.name) ?? 0) + spent);
  const met = new Set<string>();
  while (frame !== undefined) {
    if (frame.own && !met.has(frame.name)) {
      met.add(frame.name);
      within.set(frame.name, (within.get(frame.name) ?? 0) + spent);
    }
    frame = frame.parent === undefined ? undefined : frames.get(frame.parent);
  }
});
process.stdout.write(`busy ${round(total / 1e6)} s of ${round((end - Math.max(0, from)) / 1e6, 1)} s\n`);
table("time of their own", self, total);
table("time with all they call (this repository's functions)", within, total);
