/**
 * A model service for a test that runs a real pi: it speaks the OpenAI chat
 * completions stream on this machine, and the test answers each request
 * itself. `models.json` in a home folder of the test names it, so no real
 * sign-in is needed or read.
 */

import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { installScriptedClaude } from "./scripted-claude-install.ts";

const DEV_PI = resolve(import.meta.dir, "../../node_modules/.bin/pi");

/** The model a queue names to use the fake service. */
export const FAKE_MODEL = "fake/fake-model";

export interface ModelRequest {
  /** The whole request as text, to look for what the agent was told. */
  readonly text: string;
  /** Answers with text, which ends the agent's turn. */
  say(text: string): void;
  /** Answers with one tool call, whose result the next request holds. */
  call(tool: string, input: Readonly<Record<string, unknown>>): void;
}

export interface FakeModel {
  /** The next request not given out yet. */
  next(): Promise<ModelRequest>;
  readonly url: string;
  stop(): void;
}

function chunk(delta: Record<string, unknown>, finish: string | null): string {
  const value = {
    id: "answer",
    object: "chat.completion.chunk",
    created: 0,
    model: "fake-model",
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(finish === null ? {} : { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
  };
  return `data: ${JSON.stringify(value)}\n\n`;
}

export function startFakeModel(): FakeModel {
  const unread: ModelRequest[] = [];
  const waiting: ((request: ModelRequest) => void)[] = [];
  let calls = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const text = await request.text();
      return await new Promise<Response>((answer) => {
        const stream = (body: string): void =>
          answer(new Response(`${body}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }));
        const made: ModelRequest = {
          text,
          say: (words) => stream(chunk({ role: "assistant", content: words }, null) + chunk({}, "stop")),
          call: (tool, input) => {
            calls += 1;
            const call = { index: 0, id: `call_${calls}`, type: "function", function: { name: tool, arguments: JSON.stringify(input) } };
            stream(chunk({ role: "assistant", tool_calls: [call] }, null) + chunk({}, "tool_calls"));
          },
        };
        const waiter = waiting.shift();
        if (waiter === undefined) unread.push(made);
        else waiter(made);
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/v1`,
    next: () => {
      const ready = unread.shift();
      return ready === undefined ? new Promise((resolve_) => waiting.push(resolve_)) : Promise.resolve(ready);
    },
    stop: () => void server.stop(true),
  };
}

/**
 * Makes a home folder whose pi and claude use the fake model, and the
 * environment a node's daemon runs with there: its own HOME, this repository's
 * pi and the scripted claude, signed in.
 */
export function agentHome(folder: string, model: FakeModel): Readonly<Record<string, string>> {
  const home = join(folder, "home");
  const bin = join(folder, "bin");
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(home, ".pi", "agent", "models.json"),
    JSON.stringify({
      providers: { fake: { baseUrl: model.url, api: "openai-completions", apiKey: "none", models: [{ id: "fake-model" }] } },
    }),
  );
  symlinkSync(DEV_PI, join(bin, "pi"));
  installScriptedClaude(bin);
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude", ".credentials.json"), '{"token":"signed-in-on-the-node"}');
  writeFileSync(join(home, ".claude", "model-url"), model.url);
  return { HOME: home, PATH: `${bin}:${process.env.PATH ?? ""}` };
}
