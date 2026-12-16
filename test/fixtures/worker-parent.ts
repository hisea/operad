/** A host process that starts one worker process and waits, for the host-death test. */

import { createWorkerProcessSession } from "../../src/agents/worker/process-session.ts";

const fake = process.argv[2] ?? "";
const marker = process.argv[3] ?? "";
createWorkerProcessSession({
  agent: "claude",
  input: { prompt: "hello", cwd: process.cwd(), access: {} },
  cwd: process.cwd(),
  workerProgram: { command: process.execPath, args: [fake, "hang", marker] },
});
setInterval(() => undefined, 1000);
await new Promise<void>(() => undefined);
