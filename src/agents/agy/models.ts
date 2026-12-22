/**
 * The models agy says it has: `agy models` prints one per line, the name and a
 * tab and its title (checked on agy 1.6.1); the value is the name and the title
 * is its display name. A line without a tab, such as the one it prints while
 * it fetches, is not a model.
 */

import { modelOption, printedList, uniqueModels, type AskEnv, type ModelOption } from "../model-ask.ts";

export function parseAgyModels(text: string): readonly ModelOption[] {
  return uniqueModels(
    text.split("\n").flatMap((line) => {
      const at = line.indexOf("\t");
      if (at < 0) return [];
      const name = line.slice(0, at).trim();
      const title = line.slice(at + 1);
      if (!/^[\w.:/-]+$/.test(name)) return [];
      const model = modelOption(name, title);
      return model === undefined ? [] : [model];
    }),
  );
}

export async function askAgyModels(env: AskEnv, command = "agy"): Promise<readonly ModelOption[]> {
  return parseAgyModels(await printedList(env, [command, "models"]));
}
