/**
 * An ACP agent that is none of those operad serves: it answers each request as
 * the `StandInScript` in its first argument says, over stdio, so the shared
 * session runner is tested without the ways of one agent. A request the script
 * does not name is answered well.
 */

import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { initialParent } from "../../fixtures/waiting.ts";

type Json = Record<string, unknown>;

/** What the agent does with one prompt, in this order. */
export interface StandInTurn {
  readonly updates?: readonly Json[];
  /** Asks for a permission with this tool call, and records the answer. */
  readonly permission?: Json;
  /** The prompt's result; `cancelled` answers only once `session/cancel` came. */
  readonly result?: Json;
  readonly error?: { readonly code: number; readonly message: string };
  readonly cancelled?: true;
  /** Works for ever, and takes no notice of a cancel. */
  readonly silent?: true;
  /** Ends the program with this code, after these words on stderr. */
  readonly exit?: { readonly code: number; readonly stderr?: string };
}

export interface StandInScript {
  /** Where every message it was sent is written, one JSON value a line. */
  readonly record: string;
  /** Where its pid is written once a prompt arrived. */
  readonly marker: string;
  readonly cannotLoad?: true;
  /** The errors of the requests before the prompt, by method. */
  readonly errors?: Readonly<Record<string, string>>;
  /** The session a load is answered with. */
  readonly loads?: string;
  /** Ends the program before it answers anything. */
  readonly exit?: { readonly code: number; readonly stderr?: string };
  /** One for each prompt; the last one stays. */
  readonly turns?: readonly StandInTurn[];
}

const SESSION = "stand-in-session";
const OPTIONS = [
  { optionId: "yes", name: "Yes", kind: "allow_once" },
  { optionId: "no", name: "No", kind: "reject_once" },
];

function send(value: Json): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`);
}

function leave(exit: { readonly code: number; readonly stderr?: string }): void {
  // Written before the program ends: `process.exit` does not wait for a pipe.
  if (exit.stderr !== undefined) writeFileSync(process.stderr.fd, exit.stderr);
  process.exit(exit.code);
}

function run(script: StandInScript): void {
  if (script.exit !== undefined) leave(script.exit);
  let prompts = 0;
  let cancelled: () => void = () => undefined;
  let answered: () => void = () => undefined;

  const prompted = async (id: unknown): Promise<void> => {
    const turn = script.turns?.[Math.min(prompts, script.turns.length - 1)] ?? {};
    prompts += 1;
    const cancel = new Promise<void>((resolve) => {
      cancelled = resolve;
    });
    writeFileSync(script.marker, String(process.pid));
    for (const update of turn.updates ?? []) {
      send({ method: "session/update", params: { sessionId: SESSION, update } });
    }
    if (turn.permission !== undefined) {
      const answer = new Promise<void>((resolve) => {
        answered = resolve;
      });
      send({
        id: "ask-1",
        method: "session/request_permission",
        params: { sessionId: SESSION, toolCall: turn.permission, options: OPTIONS },
      });
      await answer;
    }
    if (turn.exit !== undefined) leave(turn.exit);
    if (turn.silent === true) return;
    if (turn.cancelled === true) await cancel;
    if (turn.error !== undefined) send({ id, error: turn.error });
    else send({ id, result: turn.result ?? { stopReason: turn.cancelled === true ? "cancelled" : "end_turn" } });
  };

  const results: Readonly<Record<string, () => Json>> = {
    initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: script.cannotLoad !== true } }),
    "session/new": () => ({ sessionId: SESSION }),
    "session/load": () => (script.loads === undefined ? {} : { sessionId: script.loads }),
    "session/set_config_option": () => ({}),
  };

  createInterface({ input: process.stdin }).on("line", (line) => {
    appendFileSync(script.record, `${line}\n`);
    const message = JSON.parse(line) as Json;
    const { id, method } = message;
    if (method === undefined) answered();
    else if (method === "session/cancel") cancelled();
    else if (method === "session/prompt") void prompted(id);
    else {
      const said = script.errors?.[String(method)];
      if (said !== undefined) send({ id, error: { code: -32000, message: said } });
      else send({ id, result: results[String(method)]?.() ?? {} });
    }
  });
}

if (import.meta.main) {
  // A test that died leaves nothing behind: no agent outlives its starter.
  setInterval(() => {
    if (process.ppid !== initialParent) process.exit(0);
  }, 200);
  run(JSON.parse(process.argv[2] ?? "{}") as StandInScript);
}
