#!/usr/bin/env bun
/**
 * A child process for the store crash test. It resumes its sequence from the
 * log, then appends whole batches forever. It reports "writing" just before a
 * batch and "batch" after it commits, so the parent can kill it mid-append.
 */
import { randomUUID } from "node:crypto";
import { writeSync } from "node:fs";
import { openStore } from "../../src/index.ts";

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const path = process.env.OPERAD_STORE_PATH;
if (path === undefined || path.length === 0) fail("missing OPERAD_STORE_PATH");

const store = openStore({ path, follow: false });
let seq = 0;
for await (const fact of store.read()) seq = fact.seq;

for (;;) {
  const token = randomUUID();
  const count = 200;
  const facts = Array.from({ length: count }, (_value, index) => ({
    kind: "crash",
    payload: {
      token,
      index,
      count,
      text: "x".repeat(800),
    },
    cause: "loop",
  }));
  writeSync(1, `${JSON.stringify({ writing: seq })}\n`);
  const result = store.append(facts, { expectedSeq: seq });
  seq = result.lastSeq;
  writeSync(1, `${JSON.stringify({ batch: seq, token, count })}\n`);
}
