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
