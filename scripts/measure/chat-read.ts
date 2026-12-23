/**
 * How long a server takes to answer the read of a made chat, whole and in
 * parts, and how large the answer is: `bun scripts/measure/chat-read.ts`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { madeMessages } from "../../desktop/test/bigchat.ts";
import { encodeChatMeta, messageFactPayload } from "../../src/chats/persistence.ts";
import { CHAT_OBJECT_TYPE, MESSAGE_FACT } from "../../src/chats/types.ts";
import { createClientToken } from "../../src/connection/tokens.ts";
import { openStore } from "../../src/store/index.ts";
import { makeTempRoot, median, removePath, runMeasurement, startServe, stopServe } from "./lib.ts";

const CHAT = "bot-b0";
const RUNS = 20;

function makeHome(home: string, count: number): string {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { codex: { wallTimeSecs: 3600, stallSecs: 3600 } } }));
  writeFileSync(join(home, "bots.json"), JSON.stringify({ bots: { b0: { agent: "codex" } } }));
  const store = openStore({ path: join(home, "store.sqlite") });
  try {
    const now = Date.now();
    store.put(CHAT_OBJECT_TYPE, CHAT, encodeChatMeta({ agent: "codex", folder: join(home, "bots"), access: {}, createdAt: now, updatedAt: now }), "measure:seed");
    store.append(
      madeMessages(count).map((message) => ({
        kind: MESSAGE_FACT,
        cause: "measure:seed",
        object: { type: CHAT_OBJECT_TYPE, id: CHAT },
        payload: messageFactPayload({
          id: message.id,
          role: message.from === "agent" ? "agent" : "person",
          text: message.text,
          attachments: [],
          ...(message.items === undefined ? {} : { items: message.items }),
          ...(message.from === "agent" ? { sessionId: "made" } : { sender: { type: "person" } }),
        }),
      })),
    );
    return createClientToken(store, { client: "app" }).token;
  } finally {
    store.close();
  }
}

await runMeasurement("chat-read", async () => {
  const root = makeTempRoot();
  try {
    for (const count of [30, 300]) {
      const home = join(root, `chat-${count}`);
      const token = makeHome(home, count);
      const { child, port } = await startServe(home, root);
      try {
        for (const query of ["", "?limit=40"]) {
          const times: number[] = [];
          let bytes = 0;
          let messages = 0;
          for (let run = 0; run < RUNS; run += 1) {
            const start = performance.now();
            const response = await fetch(`http://127.0.0.1:${port}/v1/chats/${CHAT}${query}`, { headers: { authorization: `Bearer ${token}` } });
            const text = await response.text();
            times.push(performance.now() - start);
            if (!response.ok) throw new Error(`${response.status} ${text}`);
            bytes = text.length;
            messages = (JSON.parse(text) as { messages: unknown[] }).messages.length;
          }
          console.log(`${count} messages, read${query}: ${median(times).toFixed(1)} ms, ${bytes} bytes, ${messages} messages`);
        }
      } finally {
        await stopServe(child);
      }
    }
  } finally {
    removePath(root);
  }
});
