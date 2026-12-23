/**
 * A child of `service-kill.test.ts`, which is killed on the way: by its fake
 * service manager after a step there, or by itself after writing a file. One
 * way over to a new label, with the labels and folders the test gives.
 */

import { prepareServer, type PrepareOptions } from "../../src/cli/app-server.ts";
import { moveNodeService } from "../../src/cli/node-move.ts";
import { installService, realServiceHost, type ServiceHost, type ServiceSpec } from "../../src/cli/service.ts";

type Job =
  | { readonly kind: "install"; readonly spec: ServiceSpec }
  | { readonly kind: "move"; readonly spec: ServiceSpec; readonly dir: string; readonly running: string }
  | { readonly kind: "prepare"; readonly options: Omit<PrepareOptions, "host" | "commands"> };

const job = JSON.parse(process.argv[2] ?? "") as Job;
// The fake manager is found on this PATH and nowhere else.
const env = {
  PATH: process.env.PATH ?? "",
  FAKE_STATE: process.env.FAKE_STATE,
  FAKE_LOG: process.env.FAKE_LOG,
  FAKE_KILL_AT: process.env.FAKE_KILL_AT,
};

/** The real host, but the process dies as soon as it has written a file whose path ends so. */
function host(platform: NodeJS.Platform): ServiceHost {
  const real = realServiceHost(platform, env);
  const end = process.env.KILL_AFTER_WRITE;
  return {
    ...real,
    write(path, text, encoding) {
      real.write(path, text, encoding);
      if (end !== undefined && path.endsWith(end)) process.kill(process.pid, "SIGKILL");
    },
  };
}

if (job.kind === "install") await installService(job.spec, host(job.spec.platform));
else if (job.kind === "prepare") await prepareServer({ ...job.options, host: host("darwin"), commands: () => Promise.resolve([]) });
else {
  const moved = await moveNodeService({
    spec: job.spec,
    host: host(job.spec.platform),
    dir: job.dir,
    server: "https://mac.example.ts.net",
    running: job.running,
    log: (line) => console.log(line),
    stopping: () => false,
  });
  process.exitCode = moved === "moved" ? 3 : 0;
}
