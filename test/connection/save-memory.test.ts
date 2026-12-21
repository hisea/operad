/** Save memory over HTTP: the person's message in a bot's chat, and the hint a reply carries (ADR 0002 D12). */

import { afterAll, describe, expect, test } from "bun:test";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { messageJson } from "../../src/connection/resources.ts";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

async function refusal(call: Promise<unknown>): Promise<OperadApiError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof OperadApiError) return error;
    throw error;
  }
  throw new Error("the request was not refused");
}

describe("Save memory", () => {
  test("sends the person's message Save memory in a bot's chat, marked as the save turn, and the bot answers it", async () => {
    const f = await httpFixture();
    const receipt = await f.api.saveMemory("bot-helper");
    expect(receipt).toMatchObject({ chat: "bot-helper", delivered: false, message: { from: "person", text: "Save memory" } });
    const session = await f.adapter.session();
    session.text("Proposed one change.");
    session.end();
    const stored = (await f.chats.messages("bot-helper")).find((message) => message.role === "person");
    expect(stored?.saveMemory).toBe(true);
    // The mark is the server's: a client reads the message as any other.
    expect(JSON.stringify(receipt)).not.toContain("saveMemory");
    await f.stop();
  });

  test("waits while a reply runs, as any message does", async () => {
    const f = await httpFixture();
    await f.api.sendMessage("bot-helper", { text: "begin" });
    const session = await f.adapter.session();
    const receipt = await f.api.saveMemory("bot-helper");
    expect(receipt.waiting).toMatchObject({ text: "Save memory" });
    session.end();
    const next = await f.adapter.session();
    next.end();
    const sent = (await f.chats.messages("bot-helper")).filter((message) => message.text === "Save memory");
    expect(sent.map((message) => message.saveMemory)).toEqual([true]);
    await f.stop();
  });

  test("a chat that is not a bot's refuses it", async () => {
    const f = await httpFixture();
    const refused = await refusal(f.api.saveMemory("project-alpha"));
    expect(refused.status).toBe(409);
    expect(refused.message).toBe("Only a bot's chat has a memory to save.");
    await f.stop();
  });

  test("a reply's hint reaches the clients as memoryHint", () => {
    const base = { id: "m1", role: "agent" as const, text: "ok", attachments: [], time: 1, seq: 1 };
    expect(messageJson({ ...base, memoryHint: 90 })).toMatchObject({ memoryHint: 90 });
    expect(messageJson(base)).not.toHaveProperty("memoryHint");
    expect(messageJson({ ...base, compacted: true })).not.toHaveProperty("compacted");
  });
});
