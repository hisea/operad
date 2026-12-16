import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { openStore, type Fact } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const CHILD = join(import.meta.dir, "..", "fixtures", "store-append-child.ts");

interface LineReader {
  next(): Promise<string | null>;
  cancel(): Promise<void>;
}

function lineReader(stream: ReadableStream<Uint8Array>): LineReader {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  return {
    async next(): Promise<string | null> {
      for (;;) {
        const newline = pending.indexOf("\n");
        if (newline >= 0) {
          const line = pending.slice(0, newline);
          pending = pending.slice(newline + 1);
          return line;
        }
        const { value, done } = await reader.read();
        if (done) {
          if (pending.length === 0) return null;
          const line = pending;
          pending = "";
          return line;
        }
        pending += decoder.decode(value, { stream: true });
      }
    },
    async cancel(): Promise<void> {
      await reader.cancel();
    },
  };
}

async function collect(facts: AsyncIterable<Fact>): Promise<Fact[]> {
  const result: Fact[] = [];
  for await (const fact of facts) result.push(fact);
  return result;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function assertWholeBatches(facts: readonly Fact[]): void {
  const seenTokens = new Set<string>();
  const batches = new Map<string, { index: number; count: number }[]>();
  facts.forEach((fact, position) => {
    expect(fact.seq).toBe(position + 1);
    expect(fact.kind).toBe("crash");
    const payload = fact.payload as {
      token?: unknown;
      index?: unknown;
      count?: unknown;
    };
    expect(typeof payload.token).toBe("string");
    expect(Number.isInteger(payload.index)).toBe(true);
    expect(Number.isInteger(payload.count)).toBe(true);
    const token = payload.token as string;
    const index = payload.index as number;
    const count = payload.count as number;
    if (!batches.has(token)) {
      expect(seenTokens.has(token)).toBe(false);
      seenTokens.add(token);
      batches.set(token, []);
    } else {
      // A batch that is interrupted leaves nothing behind; a token stays contiguous.
      const lastToken = previousToken(facts, position);
      expect(lastToken).toBe(token);
    }
    const entries = batches.get(token) ?? [];
    entries.push({ index, count });
  });
  for (const entries of batches.values()) {
    entries.sort((left, right) => left.index - right.index);
    const first = entries[0];
    if (first === undefined) throw new Error("a batch had no facts");
    expect(entries).toHaveLength(first.count);
    entries.forEach((entry, index) => {
      expect(entry.index).toBe(index);
      expect(entry.count).toBe(first.count);
    });
  }
}

function previousToken(facts: readonly Fact[], position: number): string | undefined {
  const previous = facts[position - 1];
  if (previous === undefined) return undefined;
  return (previous.payload as { token?: string }).token;
}

test("SIGKILL mid-append leaves whole batches, contiguous sequences and a resumable log", async () => {
  const root = await tempRoot();
  const path = join(root, "store.sqlite");
  let lastCount = 0;
  try {
    for (let kill = 0; kill < 6; kill += 1) {
      const proc = Bun.spawn([process.execPath, CHILD], {
        env: { ...process.env, OPERAD_STORE_PATH: path },
        stdout: "pipe",
        stderr: "pipe",
      });
      const lines = lineReader(proc.stdout);
      try {
        const first = await withTimeout(
          lines.next(),
          15_000,
          `crash child ${kill} did not enter an append`,
        );
        if (first === null) {
          const stderr = await new Response(proc.stderr).text();
          throw new Error(`crash child ${kill} ended before its first append: ${stderr}`);
        }
        expect(JSON.parse(first)).toEqual({ appending: true });
        const batch = await withTimeout(
          lines.next(),
          15_000,
          `crash child ${kill} did not commit its first batch`,
        );
        if (batch === null) {
          const stderr = await new Response(proc.stderr).text();
          throw new Error(`crash child ${kill} ended before its first batch: ${stderr}`);
        }
        expect(JSON.parse(batch)).toHaveProperty("batch");
        const next = await withTimeout(
          lines.next(),
          15_000,
          `crash child ${kill} did not enter its second append`,
        );
        if (next === null) {
          const stderr = await new Response(proc.stderr).text();
          throw new Error(`crash child ${kill} ended before its second append: ${stderr}`);
        }
        expect(JSON.parse(next)).toEqual({ appending: true });

        // The clock reported from inside the child's next append transaction.
        proc.kill("SIGKILL");
        await proc.exited;
      } finally {
        if (proc.exitCode === null) proc.kill("SIGKILL");
        await proc.exited;
        await lines.cancel();
      }

      const store = openStore({ path, follow: false });
      try {
        const facts = await collect(store.read());
        expect(facts.length).toBeGreaterThan(lastCount);
        assertWholeBatches(facts);
        lastCount = facts.length;
      } finally {
        store.close();
      }
    }

    // Resume after all crashes from the log alone: read the last position and
    // append the next fact with that expected sequence.
    const store = openStore({ path, follow: false });
    try {
      const facts = await collect(store.read());
      const lastSeq = facts[facts.length - 1]?.seq ?? 0;
      expect(lastSeq).toBe(lastCount);
      const resumed = store.append(
        [{ kind: "resumed", payload: { from: lastSeq }, cause: lastSeq === 0 ? "start" : lastSeq }],
        { expectedSeq: lastSeq },
      );
      expect(resumed.facts[0]?.seq).toBe(lastSeq + 1);
      const tail = await collect(store.read({ after: lastSeq }));
      expect(tail.map((fact) => fact.kind)).toEqual(["resumed"]);
    } finally {
      store.close();
    }
  } finally {
    await cleanupTempRoots();
  }
}, 30_000);
