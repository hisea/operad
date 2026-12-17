import { expect, test } from "bun:test";
import type { AgentEvent } from "../../../src/agents/index.ts";
import { createLocalSession } from "../../../src/agents/worker/local.ts";

test("stop force-ends a run that ignores abort and resolves once with cancelled", async () => {
  const session = createLocalSession({
    run: async () => await new Promise<number>(() => undefined),
  });
  const seen: AgentEvent[] = [];
  const running = (async () => {
    for await (const event of session.events) seen.push(event);
  })();
  await session.stop();
  await session.stop();
  await running;
  expect(seen.filter((event) => event.type === "end")).toHaveLength(1);
  expect(seen.at(-1)).toMatchObject({ type: "end", reason: "cancelled" });
  expect(await session.sendMessage("too late")).toBe(false);
});

test("thinking lines become thinking events, each block's text once", async () => {
  const session = createLocalSession({
    run: async (io) => {
      io.line({ type: "thinking_delta", text: "first " });
      io.line({ type: "thinking_end", text: "first block" });
      io.line({ type: "thinking_end", text: "second block" });
      io.line({ type: "thinking_delta", text: "third" });
      io.line({ type: "message_end", role: "assistant" });
      io.line({ type: "thinking_end", text: "fourth" });
      io.line({ type: "result", result: "done", finalMessage: "" });
      return 0;
    },
  });
  const thought: string[] = [];
  for await (const event of session.events) {
    if (event.type === "thinking") thought.push(event.text);
  }
  expect(thought).toEqual(["first ", "block", "second block", "third", "fourth"]);
});
