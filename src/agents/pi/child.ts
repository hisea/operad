/** The pi worker child program: reads one input object and runs one session. */

import { failedChildResult, readChildInput, runChildMain } from "../worker/child.ts";
import { runWorker, type WorkerIo } from "./worker.ts";
import type { WorkerInput } from "./protocol.ts";

if (import.meta.main) {
  await runChildMain({
    parse: (value) => readChildInput<WorkerInput>(value),
    failure: failedChildResult,
    error: (message) => failedChildResult("model_error", message),
    cwd: process.argv[2],
    envToDelete: ["BASH_ENV", "ENV"],
    run: (input, io, cancel) => runWorker(input, io as unknown as WorkerIo, cancel, {}),
  });
}
