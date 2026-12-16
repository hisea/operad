import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type Store } from "../../src/store/index.ts";
import { chatMessages } from "../../src/bots/search/sources.ts";

const roots: string[] = [];
const stores: Store[] = [];

afterAll(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function say(
  store: Store,
  id: string,
  role: "user" | "assistant",
  text: string,
  extra: Record<string, string | boolean> = {},
): void {
  store.append([
    {
      kind: "chat.message",
      object: { type: "chat", id: "c1" },
      cause: "test",
      payload: {
        id,
        role,
        text,
        from: { via: "cli", id: "p" },
        attachments: [],
        source: { kind: "cli", ref: null },
        ...extra,
      },
    },
  ]);
}

test("a hidden message is not the person's and stays out of what the full-text index reads", async () => {
  const root = mkdtempSync(join(tmpdir(), "bots-hidden-"));
  roots.push(root);
  const store = openStore({ path: join(root, "store.sqlite") });
  stores.push(store);
  store.put("chat", "c1", { title: "t", cwd: root }, "test");
  say(store, "m1", "user", "before");
  say(store, "m2", "user", "", { hidden: true, instruction: "you speak first" });
  say(store, "m3", "assistant", "after");
  expect((await chatMessages(store, "c1")).map((message) => message.text)).toEqual(["before", "after"]);
});

test("messages of a stretch that is not remembered stay out of what the full-text index reads", async () => {
  const root = mkdtempSync(join(tmpdir(), "bots-private-"));
  roots.push(root);
  const store = openStore({ path: join(root, "store.sqlite") });
  stores.push(store);
  store.put("chat", "c1", { title: "t", cwd: root }, "test");
  say(store, "m1", "user", "before");
  say(store, "m2", "user", "secret plan", { private: true });
  say(store, "m3", "assistant", "secret answer", { private: true });
  say(store, "m4", "user", "after");
  expect((await chatMessages(store, "c1")).map((message) => message.text)).toEqual(["before", "after"]);
});
