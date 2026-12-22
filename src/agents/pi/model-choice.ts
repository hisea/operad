/** Which model a run that was told none gets. */

import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { messageOf } from "../../platform/support.ts";
import { authFileProviders } from "./auth-file.ts";
import type { WorkerInput } from "./protocol.ts";

/**
 * The model of a run that was told none, when pi would find none by itself: the
 * catalogue's default model of the first signed-in provider that has models,
 * else that provider's first. The preferred provider goes first, then the one
 * pi's auth file got last. A usable model the `models` setting offers goes
 * before any it leaves out. Undefined leaves the choice to pi: nobody is signed
 * in, or the session or pi's own settings name a model pi can use. Asking pi
 * what is available is also what lets pi restore either of those, because the
 * runtime is made without a refresh.
 */
export async function signedInModel(
  input: WorkerInput,
  runtime: ModelRuntime,
  known: {
    readonly saved: { readonly provider: string; readonly modelId: string } | null;
    readonly own: { readonly provider: string | undefined; readonly modelId: string | undefined };
    readonly defaults: () => Promise<Readonly<Record<string, unknown>>>;
    readonly log: (message: string) => void;
  },
): Promise<ReturnType<ModelRuntime["getModel"]>> {
  const listed = input.authFileClosed === true ? undefined : await authFileProviders(input.authPath);
  if (listed?.length === 0) return undefined;
  let available: Awaited<ReturnType<ModelRuntime["getAvailable"]>>;
  try {
    available = await runtime.getAvailable();
  } catch (error) {
    known.log(`pi could not list the models it can use: ${messageOf(error)}`);
    return undefined;
  }
  // With the file closed to operad, pi says which providers it can use: those of its available models, in its order.
  const signedIn = listed ?? [...new Set(available.map((model) => model.provider))].toReversed();
  const usable = (provider: string | undefined, id: string | undefined): boolean =>
    available.some((model) => model.provider === provider && model.id === id);
  if (known.saved !== null && usable(known.saved.provider, known.saved.modelId)) return undefined;
  if (usable(known.own.provider, known.own.modelId)) return undefined;
  const defaults = await known.defaults();
  const preferred = input.preferProvider === undefined ? [] : [input.preferProvider];
  const order = [...preferred, ...signedIn.toReversed()].filter((provider) => signedIn.includes(provider));
  const firstOf = (candidates: typeof available) => {
    for (const provider of order) {
      const models = candidates.filter((model) => model.provider === provider);
      const found = models.find((model) => model.id === defaults[provider]) ?? models[0];
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const offered = new Set(input.offeredModels);
  const found = firstOf(available.filter((model) => offered.has(`${model.provider}/${model.id}`))) ?? firstOf(available);
  if (found !== undefined) known.log(`no model was named; using ${found.provider}/${found.id}`);
  return found;
}
