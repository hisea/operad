/**
 * The models claude says it has: the answer to the `initialize` request of its
 * stream-json protocol carries them (checked on claude 2.1.355), and nothing is
 * sent to a model. The answer also holds the account; only the model names and
 * their display names are read from it. Each value is what `--model` takes (an
 * alias such as `sonnet`); the entry named `default` is the person's "Default"
 * and is left out.
 */

import { isRecord } from "../../platform/support.ts";
import { modelOption, talk, uniqueModels, type AskEnv, type ModelOption } from "../model-ask.ts";

const REQUEST_ID = "operad-models";

/** The models in the `initialize` answer's `models`, with the display name each gives. */
export function parseClaudeModels(answer: unknown): readonly ModelOption[] {
  const models = isRecord(answer) ? answer.models : undefined;
  if (!Array.isArray(models)) return [];
  return uniqueModels(
    models.flatMap((entry) => {
      if (!isRecord(entry) || typeof entry.value !== "string" || entry.value.trim() === "default") return [];
      const model = modelOption(entry.value, entry.displayName);
      return model === undefined ? [] : [model];
    }),
  );
}

/** Asks a claude that has no turn to run. */
export async function askClaudeModels(env: AskEnv, command = "claude"): Promise<readonly ModelOption[]> {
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
