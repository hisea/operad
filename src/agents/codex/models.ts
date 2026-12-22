/**
 * The models codex says it has: its app-server's `model/list` method (the
 * protocol of `codex app-server generate-json-schema`, checked on codex-cli
 * 0.177.4). A model hidden from its own picker is left out. The list comes in
 * pages; each is asked for in turn, up to `MAX_PAGES`.
 */

import { isRecord } from "../../platform/support.ts";
import { modelOption, talk, uniqueModels, type AskEnv, type ModelOption } from "../model-ask.ts";

const MAX_PAGES = 20;

/** The models of one `model/list` answer, and the cursor of the next page when there is one. */
export function parseCodexModels(result: unknown): { readonly models: readonly ModelOption[]; readonly next?: string } {
  if (!isRecord(result) || !Array.isArray(result.data)) return { models: [] };
  const models = result.data.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.model !== "string" || entry.hidden === true) return [];
    const model = modelOption(entry.model, entry.displayName);
    return model === undefined ? [] : [model];
  });
  return { models, ...(typeof result.nextCursor === "string" && result.nextCursor.length > 0 ? { next: result.nextCursor } : {}) };
}

/** Asks a fresh app-server, which starts no thread. */
export async function askCodexModels(env: AskEnv, command = "codex"): Promise<readonly ModelOption[]> {
  const found: ModelOption[] = [];
  let pages = 0;
  return await talk(env, [command, "app-server"], {
    opening: [{ id: 1, method: "initialize", params: { clientInfo: { name: "operad", title: "operad", version: "0" } } }],
    on: (message) => {
      if (message.id === 1) {
        if (message.error !== undefined) return { fail: "it refused to start" };
        return { send: [{ method: "initialized" }, { id: 2, method: "model/list", params: {} }] };
      }
      if (typeof message.id !== "number" || message.id < 2) return undefined;
      if (message.error !== undefined) return { fail: "it refused the question" };
      const page = parseCodexModels(message.result);
      found.push(...page.models);
      pages += 1;
      if (page.next !== undefined && pages < MAX_PAGES) {
        return { send: [{ id: 2 + pages, method: "model/list", params: { cursor: page.next } }] };
      }
      const models = uniqueModels(found);
      return models.length === 0 ? { fail: "it named no model" } : { done: models };
    },
  });
}
