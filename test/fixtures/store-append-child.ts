#!/usr/bin/env bun
/**
 * A child process for the store crash test. It resumes its sequence from the
 * log, then appends whole batches forever. Its injected clock reports from
 * inside the append transaction, so the parent can kill it mid-append, and it
 * reports after a batch commits.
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

const store = openStore({
  path,
  follow: false,
  clock: () => {
    writeSync(1, `${JSON.stringify({ appending: true })}\n`);
    return Date.now();
  },
});
let seq = 0;
for await (const fact of store.read()) seq = fact.seq;

for (;;) {
  const token = randomUUID();
  const count = 3000;
  const facts = Array.from({ length: count }, (_value, index) => ({
    kind: "crash",
    payload: {
      token,
      index,
      count,
      text: "x".repeat(400),
    },
    cause: "loop",
  }));
  const result = store.append(facts, { expectedSeq: seq });
  seq = result.lastSeq;
  writeSync(1, `${JSON.stringify({ batch: seq, token, count })}\n`);
}
