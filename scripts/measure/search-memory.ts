/**
 * Measures what a bot's search costs the server's process: the first look
 * after a start, which goes over every chat, and the next one, after eight
 * tasks were changed. The store is made in a temporary folder with filler
 * text: 14 copies of a 15 KB row and a chat of 60 KB for each task.
 *
 * Run: bun scripts/measure/search-memory.ts [--tasks 1000]
 * It takes about 20 seconds.
 */

import { join } from "node:path";
import { openStore, type ObjectWrite } from "../../src/store/index.ts";
import { MemorySearch } from "../../src/bots/search/service.ts";
import { makeTempRoot, round, runMeasurement } from "./lib.ts";

const MIB = 1024 * 1024;
const at = process.argv.indexOf("--tasks");
const tasks = at < 0 ? 1_000 : Number(process.argv[at + 1]);
if (!Number.isInteger(tasks) || tasks < 1) throw new Error("--tasks needs a positive whole number");

function filler(length: number, seed: number): string {
  const word = `w${seed.toString(36)} `;
  return word.repeat(Math.ceil(length / word.length)).slice(0, length);
}

async function seed(home: string): Promise<void> {
  const store = openStore({ path: join(home, "store.sqlite") });
  for (let index = 0; index < tasks; index += 1) {
    const id = `t${index}`;
    const writes: ObjectWrite[] = [{ type: "chat", id, data: { folder: home, title: id } }];
    for (let copy = 0; copy < 14; copy += 1) writes.push({ type: "task", id, data: { text: filler(15_000, index) } });
    store.putMany(writes, "measure");
    store.append(
      [0, 1, 2].map((message) => ({
        kind: "chat.message",
        cause: "measure",
        object: { type: "chat", id },
        payload: { id: `${id}-${message}`, role: "agent", text: filler(20_000, index + message), attachments: [] },
      })),
    );
  }
  store.close();
  // The index file stays between starts; this makes it, so a start is measured and not the first of all.
  await inFreshProcess(home);
}

/** Runs the two looks in a process of its own, whose memory holds nothing else. */
async function inFreshProcess(home: string): Promise<unknown> {
  const child = Bun.spawn([process.execPath, import.meta.path, "--look", home], { stdout: "pipe", stderr: "inherit" });
  const text = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) throw new Error("the look failed");
  return JSON.parse(text);
}

async function look(home: string): Promise<void> {
  const store = openStore({ path: join(home, "store.sqlite") });
  const search = new MemorySearch(home);
  const seen: Record<string, unknown>[] = [];
  const once = async (what: string): Promise<void> => {
    const cpu = process.cpuUsage();
    await search.refresh(store);
    const used = process.cpuUsage(cpu);
    // In KiB.
    const peak = process.resourceUsage().maxRSS * 1024;
    Bun.gc(true);
    seen.push({
      what,
      cpuMs: round((used.user + used.system) / 1000, 0),
      peakRssMiB: round(peak / MIB, 0),
      heapMiB: round(process.memoryUsage().heapUsed / MIB, 0),
    });
  };
  await once("first look after a start");
  for (let index = 0; index < 8; index += 1) store.put("task", `t${index}`, { text: filler(15_000, index + 1) }, "measure");
  await once("next look");
  search.close();
  store.close();
  process.stdout.write(`${JSON.stringify(seen)}\n`);
}

const child = process.argv.indexOf("--look");
if (child >= 0) await look(process.argv[child + 1] ?? "");
else {
  await runMeasurement("search-memory", async () => {
    const home = makeTempRoot("operad-measure-search-");
    await seed(home);
    process.stdout.write(`${JSON.stringify({ tasks, looks: await inFreshProcess(home) }, undefined, 2)}\n`);
  });
}
