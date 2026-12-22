/**
 * The agent's own question (ADR 0026 D6): pi has no tool a model asks a person
 * with, so operad gives it one when the host can ask a form.
 */

import {
  ASK_TOOL_DESCRIPTION,
  ASK_TOOL_NAME,
  ASK_TOOL_SCHEMA,
  askToolForm,
  askToolResult,
  holdsSecretValue,
} from "../worker/ask-tool.ts";
import { untilCancelled, type PiRun } from "./run.ts";

/** The ask tool of one run, in the list pi takes; none when the host cannot ask. */
export function askToolsOf(run: PiRun) {
  const askForm = run.io.askForm?.bind(run.io);
  if (askForm === undefined) return [];
  return [
    {
      name: `operad_${ASK_TOOL_NAME}`,
      label: `operad ${ASK_TOOL_NAME}`,
      description: ASK_TOOL_DESCRIPTION,
      parameters: { ...ASK_TOOL_SCHEMA },
      async execute(id: string, params: Record<string, unknown>) {
        if (run.quiet) throw new Error("nobody can be asked during this turn");
        if (run.profile().background === true) {
          throw new Error("a task does not ask a person; continue without an answer");
        }
        const questions = askToolForm(params);
        if (questions.length === 0) throw new Error("the call named no question a person can answer");
        // The raw input, before a text is cut or JSON-escaped.
        if (holdsSecretValue(params, run.secrets)) {
          throw new Error("the question holds a secret value, so nobody is asked about it");
        }
        const got = await askForm({ questions, session: run.sessionFile });
        if (got.decision === "stop") {
          // The grace passed: the host ends this program, and the answer
          // comes back to the resumed session as text.
          await untilCancelled(run);
          run.blocked.add(id);
          throw new Error("waiting for an answer");
        }
        if (got.decision === "rejected") throw new Error("nobody answered the questions");
        return {
          content: [{ type: "text" as const, text: askToolResult(questions, got.answers, got.note) }],
          details: {},
        };
      },
    },
  ];
}
