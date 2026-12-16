/** A minimal child entry that changes to the session folder and reports it. */

import { writeFileSync } from "node:fs";
import { runChildMain } from "../../src/agents/worker/child.ts";

const marker = process.argv[2] ?? "";
const sessionCwd = process.argv[3];
await runChildMain({
  parse: (value) => ({ ok: true, input: value }),
  failure: (_reason, message) => ({
    type: "result",
    result: "failed",
    sessionId: null,
    usage: {},
    cost: null,
    finalMessage: null,
    reason: "invalid_input",
    message,
  }),
  error: (message) => ({
    type: "result",
    result: "failed",
    sessionId: null,
    usage: {},
    cost: null,
    finalMessage: null,
    reason: "model_error",
    message,
  }),
  cwd: sessionCwd,
  run: async (_input, io) => {
    if (marker !== "") writeFileSync(marker, process.cwd());
    io.line({
      type: "result",
      result: "done",
      sessionId: "chdir-session",
      usage: {},
      cost: null,
      finalMessage: "ok",
    });
    return 0;
  },
});
