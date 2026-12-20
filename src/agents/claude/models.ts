/**
 * The models claude says it has: the answer to the `initialize` request of its
 * stream-json protocol carries them (checked on claude 2.1.353), and nothing is
 * sent to a model. The answer also holds the account; only the model names are
 * read from it. Each name is what `--model` takes (an alias such as `sonnet`);
 * the entry named `default` is the person's "Default" and is left out.
 */

import { isRecord } from "../../platform/support.ts";
import { unique, talk, type AskEnv } from "../model-ask.ts";

const REQUEST_ID = "operad-models";

/** The model names in the `initialize` answer's `models`. */
export function parseClaudeModels(answer: unknown): readonly string[] {
  const models = isRecord(answer) ? answer.models : undefined;
  if (!Array.isArray(models)) return [];
  return unique(
    models.flatMap((entry) =>
      isRecord(entry) && typeof entry.value === "string" && entry.value !== "default" ? [entry.value.trim()] : [],
    ),
  );
}

/** Asks a claude that has no turn to run. */
export async function askClaudeModels(env: AskEnv, command = "claude"): Promise<readonly string[]> {
  return await talk(env, [command, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"], {
    opening: [{ type: "control_request", request_id: REQUEST_ID, request: { subtype: "initialize" } }],
    on: (message) => {
      if (message.type !== "control_response" || !isRecord(message.response)) return undefined;
      if (message.response.request_id !== REQUEST_ID) return undefined;
      if (message.response.subtype !== "success") return { fail: "it refused the question" };
      const models = parseClaudeModels(message.response.response);
      return models.length === 0 ? { fail: "it named no model" } : { done: models };
    },
  });
}
