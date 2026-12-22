/**
 * The models grok says it has: `grok models` prints a sign-in line, the default
 * and then `Available models:` with a `- name` line each, the default one marked
 * `*` and `(default)` (checked on grok 2.0.25). Only the names under that heading
 * are kept; `default` itself is the person's "Default" and is left out.
 */

import { printedList, unique, type AskEnv, type ModelOption } from "../model-ask.ts";

export function parseGrokModels(text: string): readonly ModelOption[] {
  const names: string[] = [];
  let listed = false;
  for (const line of text.split("\n")) {
    if (/^\s*available models:\s*$/i.test(line)) {
      listed = true;
      continue;
    }
    if (!listed) continue;
    const found = /^\s*[-*]\s+(\S+)/.exec(line);
    if (found?.[1] !== undefined && found[1] !== "default") names.push(found[1]);
  }
  return unique(names).map((value) => ({ value }));
}

export async function askGrokModels(env: AskEnv, command = "grok"): Promise<readonly ModelOption[]> {
  return parseGrokModels(await printedList(env, [command, "models"]));
}
