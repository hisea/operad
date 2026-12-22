/**
 * The models pi says it has: `pi --list-models` prints a table of the models of
 * the providers pi can use under a header row, `provider model context max-out
 * thinking images`, one row each (checked on pi 1.10.0). A name is written as
 * operad passes it to pi, `provider/model`; pi reads it back at the first slash,
 * so a model whose own name holds one is whole.
 *
 * pi is found as its adapter finds it: the command on PATH, else the copy in
 * operad's own home.
 */

import { AskFailed, printedList, unique, type AskEnv, type ModelOption } from "../model-ask.ts";
import { DEFAULT_PI_COMMAND, findPi, type PiInstall } from "./pi-install.ts";

/** A row of the table: provider, model, context, max-out, then thinking and images as yes or no. */
const ROW = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(?:yes|no)\s+(?:yes|no)$/;

/** The `provider/model` of each row of pi's table after its header; a line before the header or of another shape is no model, and with no header there is none. */
/** The models pi lists: its values with no display names (the table has none). */
export function parsePiModels(text: string): readonly ModelOption[] {
  const names: string[] = [];
  let header = false;
  for (const line of text.split("\n")) {
    const words = line.trim().split(/\s+/);
    if (!header) {
      header = words[0] === "provider" && words[1] === "model" && words.length === 6;
      continue;
    }
    const row = ROW.exec(line.trim());
    if (row?.[1] !== undefined && row[2] !== undefined) names.push(`${row[1]}/${row[2]}`);
  }
  return unique(names).map((value) => ({ value }));
}

/** The pi the adapter would start, or undefined when there is none. */
export function piInstallOf(home: string | undefined): PiInstall | undefined {
  try {
    return findPi(DEFAULT_PI_COMMAND, home === undefined ? {} : { home });
  } catch {
    return undefined;
  }
}

export async function askPiModels(env: AskEnv, install: Pick<PiInstall, "command" | "args"> | undefined): Promise<readonly ModelOption[]> {
  if (install === undefined) throw new AskFailed("pi was not found");
  return parsePiModels(await printedList(env, [install.command, ...install.args, "--list-models"]));
}
