/**
 * The models pi says it has: `pi --list-models` prints a table of the models of
 * the providers pi can use, one row each, `provider model ...` under a header
 * (checked on pi 1.10.0). A name is written as operad passes it to pi,
 * `provider/model`; pi reads it back at the first slash, so a model whose own
 * name holds one is whole.
 */

import { printedList, unique, type AskEnv } from "../model-ask.ts";

/** The `provider/model` of each row of pi's table. */
export function parsePiModels(text: string): readonly string[] {
  const names: string[] = [];
  for (const line of text.split("\n")) {
    const [provider, model] = line.trim().split(/\s+/);
    if (provider === undefined || model === undefined || provider.length === 0) continue;
    if (provider === "provider" && model === "model") continue;
    names.push(`${provider}/${model}`);
  }
  return unique(names);
}

export async function askPiModels(env: AskEnv, command = "pi"): Promise<readonly string[]> {
  return parsePiModels(await printedList(env, [command, "--list-models"]));
}
