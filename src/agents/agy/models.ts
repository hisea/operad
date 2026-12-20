/**
 * The models agy says it has: `agy models` prints one per line, the name and a
 * tab and its title (checked on agy 1.6.1); only the name is kept. A line
 * without a tab, such as the one it prints while it fetches, is not a model.
 */

import { printedList, unique, type AskEnv } from "../model-ask.ts";

export function parseAgyModels(text: string): readonly string[] {
  return unique(
    text.split("\n").flatMap((line) => {
      const [name, title] = line.split("\t");
      return name !== undefined && title !== undefined && /^[\w.:/-]+$/.test(name.trim()) ? [name.trim()] : [];
    }),
  );
}

export async function askAgyModels(env: AskEnv, command = "agy"): Promise<readonly string[]> {
  return parseAgyModels(await printedList(env, [command, "models"]));
}
