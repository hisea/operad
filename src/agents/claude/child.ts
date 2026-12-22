/** The claude worker child program: reads one input object and runs one session. */

import { failedChildResult, readChildInput, runChildMain } from "../worker/child.ts";
import { runWorker, type WorkerIo } from "./worker.ts";
import type { WorkerInput } from "./protocol.ts";

function failure(reason: string, message: string): unknown {
  return failedChildResult(reason, message, { model: null });
}

if (import.meta.main) {
  await runChildMain({
    parse: (value) => readChildInput<WorkerInput>(value),
    failure,
    error: (message) => failure("model_error", message),
    cwd: process.argv[2],
    run: (input, io, cancel) => runWorker(input, io as unknown as WorkerIo, cancel, {}),
  });
}
