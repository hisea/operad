/**
 * The models pi says it has, with the names it gives. Its RPC mode answers
 * `get_available_models` with each model's provider, id and name (checked on pi
 * 1.10.0), without running a turn. The question starts pi with `--no-session`
 * and `--no-extensions`: no session file is written, and a person's extensions
 * are not loaded, while the models of the person's own `models.json` still
 * appear. The value is `provider/id`, as operad passes it to pi and as
 * `pi --list-models` prints it; pi reads it back at the first slash, so a model
 * whose own name holds one is whole. A model with an empty or missing name has
 * no name.
 *
 * The table stays as the fallback and as the source of models the RPC answer
 * lacks: when the RPC question fails, is refused, names no model or takes too
 * long, `pi --list-models` is asked as before, without names; when the RPC
 * answer stands, the table adds any model it has that the RPC answer did not
 * name. Each question is limited to the asker's time limit and the two
 * together to twice it (60 seconds with the default 30).
 *
 * pi is found as its adapter finds it: the command on PATH, else the copy in
 * operad's own home. A `pi` on PATH that does not run (it ends with 126 or 127,
 * or cannot be started) is passed over for operad's own, as the login check does
 * (ADR 0002 D10).
 */

import { isRecord } from "../../platform/support.ts";
import { AskFailed, modelOption, printedList, talk, unique, uniqueModels, type AskEnv, type ModelOption } from "../model-ask.ts";
import { findOnPath } from "../../platform/index.ts";
import { DEFAULT_PI_COMMAND, findPi, unfoundCommand, type PiInstall } from "./pi-install.ts";

/** A row of the table: provider, model, context, max-out, then thinking and images as yes or no. */
const ROW = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(?:yes|no)\s+(?:yes|no)$/;

/** The id the one RPC request carries. */
const REQUEST_ID = "1";

/** The `provider/model` of each row of pi's table after its header; a line before the header or of another shape is no model, and with no header there is none. */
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

/** The models in the `get_available_models` answer's data: `provider/id` with the name it gives; an entry without both or of another shape is no model, and an empty or missing name is no name. */
export function parsePiRpcModels(data: unknown): readonly ModelOption[] {
  if (!isRecord(data) || !Array.isArray(data.models)) return [];
  return uniqueModels(
    data.models.flatMap((entry) => {
      if (!isRecord(entry) || typeof entry.provider !== "string" || typeof entry.id !== "string") return [];
      const provider = entry.provider.trim();
      const id = entry.id.trim();
      if (provider === "" || id === "") return [];
      const model = modelOption(`${provider}/${id}`, entry.name);
      return model === undefined ? [] : [model];
    }),
  );
}

/** The pi the adapter would start, or undefined when there is none. */
export function piInstallOf(home: string | undefined): PiInstall | undefined {
  try {
    return findPi(DEFAULT_PI_COMMAND, home === undefined ? {} : { home });
  } catch {
    return undefined;
  }
}

/** The words that start a pi to ask, and the file that says which one it is. */
export type AskedPi = Pick<PiInstall, "command" | "args" | "entry">;

/** The pi whose models are asked: the one the adapter would start, else a `pi` on PATH that is no pi operad can describe. */
export function askedPiOf(home: string | undefined, path: string = process.env.PATH ?? ""): AskedPi | undefined {
  const install = piInstallOf(home);
  if (install !== undefined) return install;
  const located = findOnPath(DEFAULT_PI_COMMAND, path);
  return located === undefined ? undefined : { ...unfoundCommand(DEFAULT_PI_COMMAND, { path }), entry: located.path };
}

/** The pi that comes with operad, with nothing on PATH looked at. */
export function ownPiOf(home: string | undefined): AskedPi | undefined {
  try {
    return findPi(DEFAULT_PI_COMMAND, { path: "", ...(home === undefined ? {} : { home }) });
  } catch {
    return undefined;
  }
}

/** Asks pi for its models; a pi that does not run is passed over for operad's own. */
export async function askPiModels(
  env: AskEnv,
  install: Pick<PiInstall, "command" | "args"> | undefined,
  own?: () => Pick<PiInstall, "command" | "args"> | undefined,
): Promise<readonly ModelOption[]> {
  if (install === undefined) throw new AskFailed("pi was not found");
  try {
    return await askOnePi(env, install);
  } catch (error) {
    const other = error instanceof AskFailed && error.didNotRun ? own?.() : undefined;
    if (other === undefined) throw error;
    return await askOnePi(env, other);
  }
}

/** Asks a fresh RPC pi, which runs no turn, then the table for any model the RPC answer did not name. */
async function askOnePi(env: AskEnv, install: Pick<PiInstall, "command" | "args">): Promise<readonly ModelOption[]> {
  const base = [install.command, ...install.args];
  let asked: readonly ModelOption[] | undefined;
  let didNotRun = false;
  try {
    asked = await talk(env, [...base, "--mode", "rpc", "--no-session", "--no-extensions"], {
      opening: [{ id: REQUEST_ID, type: "get_available_models" }],
      on: (message) => {
        if (message.type !== "response" || message.id !== REQUEST_ID) return undefined;
        if (message.command !== "get_available_models") return undefined;
        if (message.success !== true) return { fail: "it refused the question" };
        const models = parsePiRpcModels(message.data);
        return models.length === 0 ? { fail: "it named no model" } : { done: models };
      },
    });
  } catch (error) {
    didNotRun = error instanceof AskFailed && error.didNotRun;
    // The table below is the fallback when RPC did not name its models.
  }
  try {
    const table = parsePiModels(await printedList(env, [...base, "--list-models"]));
    if (asked !== undefined) {
      const named = new Set(asked.map((model) => model.value));
      return [...asked, ...table.filter((model) => !named.has(model.value))];
    }
    if (table.length === 0) throw new AskFailed("it named no model");
    return table;
  } catch (error) {
    if (asked !== undefined) return asked;
    throw new AskFailed(error instanceof AskFailed ? error.message : "its list could not be read", didNotRun);
  }
}
