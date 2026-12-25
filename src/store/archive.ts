/**
 * Archiving what is kept only for looking back: the content of an `object.put`
 * fact whose object was written again, once it is three days old. Nothing reads
 * it (the row's place, object, cause and time are what is read), and it is most
 * of a store. The whole rows are first written to a compressed file, which is
 * synced, moved into place and read back, and only then are their contents
 * emptied from the store. A stop at any point leaves each content in the store,
 * in a file, or in both.
 */

import { randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { syncDirectory, writeFileAtomic } from "../platform/atomic-write.ts";
import { isMissingFile } from "../platform/support.ts";
import type { ArchivableFact, Store } from "./types.ts";

/** How old a replaced content is before it is archived. */
export const ARCHIVE_AFTER_MS = 3 * 86_400_000;

/**
 * What one batch holds at most. A batch is one file and one write transaction,
 * and the event loop is free while it is compressed and written.
 */
const BATCH_ROWS = 500;
const BATCH_BYTES = 4 * 1024 * 1024;

/** A place in one batch, for a test that stops the process there. */
export type ArchiveStep = "written" | "moved" | "checked" | "emptying" | "emptied";

export interface ArchiveOptions {
  readonly store: Store;
  /** The folder the files go to, `<home>/archive/store`. */
  readonly folder: string;
  readonly now: () => number;
  /** True for a fact whose content stays in the store. */
  readonly keep?: ((fact: ArchivableFact) => boolean) | undefined;
  readonly isClosed?: (() => boolean) | undefined;
  readonly batchRows?: number | undefined;
  readonly batchBytes?: number | undefined;
  readonly onStep?: ((step: ArchiveStep) => void) | undefined;
}

export interface ArchiveResult {
  readonly facts: number;
  readonly files: number;
}

/** The row as it is stored, on one line: the payload and the cause are JSON already. */
function line(fact: ArchivableFact): string {
  const json = (text: string): string => (text.includes("\n") ? JSON.stringify(JSON.parse(text)) : text);
  return (
    `{"seq":${fact.seq},"kind":${JSON.stringify(fact.kind)},"object_type":${JSON.stringify(fact.object.type)},` +
    `"object_id":${JSON.stringify(fact.object.id)},"payload":${json(fact.payload)},"cause":${json(fact.cause)},"time":${fact.time}}\n`
  );
}

/** A name that sorts by the time it was written and cannot collide. */
function fileName(time: number, firstSeq: number): string {
  const stamp = new Date(time).toISOString().replace(/[-:]/g, "");
  return `${stamp}-${String(firstSeq).padStart(12, "0")}-${randomBytes(4).toString("hex")}.jsonl.zst`;
}

/** Makes the folder and its parent, both of mode 700, and flushes their entries. */
async function makeFolder(folder: string): Promise<void> {
  for (const path of [dirname(folder), folder]) {
    await mkdir(path, { recursive: true, mode: 0o700 });
    await chmod(path, 0o700);
    await syncDirectory(dirname(path));
  }
}

/** Takes away what a stopped pass left half written. */
async function removeUnfinished(folder: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch (error) {
    if (isMissingFile(error)) return;
    throw error;
  }
  for (const name of names) {
    if (name.startsWith(".") && name.endsWith(".tmp")) await rm(join(folder, name), { force: true });
  }
}

async function writeBatch(options: ArchiveOptions, facts: readonly ArchivableFact[], first: number): Promise<void> {
  const text = Buffer.from(facts.map(line).join(""), "utf8");
  const path = join(options.folder, fileName(options.now(), first));
  await writeFileAtomic(path, await Bun.zstdCompress(text), {
    mode: 0o600,
    beforeRename: () => options.onStep?.("written"),
  });
  await syncDirectory(options.folder);
  options.onStep?.("moved");
  // Only files that were compared stay: one that cannot be read back, or reads back otherwise, goes.
  let same = false;
  try {
    same = text.equals(await Bun.zstdDecompress(await readFile(path)));
  } finally {
    if (!same) {
      await rm(path, { force: true });
      await syncDirectory(options.folder);
    }
  }
  if (!same) throw new Error(`${path} does not read back as it was written; nothing was emptied`);
  options.onStep?.("checked");
}

/** Archives every content that is due, a batch at a time. */
export async function archiveFacts(options: ArchiveOptions): Promise<ArchiveResult> {
  const before = options.now() - ARCHIVE_AFTER_MS;
  const closed = (): boolean => options.isClosed?.() === true;
  let after = 0;
  let count = 0;
  let files = 0;
  await removeUnfinished(options.folder);
  while (!closed()) {
    const batch = options.store.archivable({
      after,
      before,
      rows: options.batchRows ?? BATCH_ROWS,
      bytes: options.batchBytes ?? BATCH_BYTES,
      ...(options.keep === undefined ? {} : { keep: options.keep }),
    });
    const first = batch.facts[0];
    if (first !== undefined) {
      if (files === 0) await makeFolder(options.folder);
      await writeBatch(options, batch.facts, first.seq);
      if (closed()) break;
      options.store.emptyFacts(
        batch.facts.map((fact) => fact.seq),
        () => options.onStep?.("emptying"),
      );
      options.onStep?.("emptied");
      files += 1;
      count += batch.facts.length;
    }
    if (batch.next === undefined) break;
    after = batch.next;
    // What waits on the event loop gets its turn between two batches.
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return { facts: count, files };
}
