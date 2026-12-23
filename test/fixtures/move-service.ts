/**
 * A child of `service-kill.test.ts`, which its fake service manager kills: one
 * way over to a new label, with the labels and folders the test gives.
 */

import { prepareServer, type PrepareOptions } from "../../src/cli/app-server.ts";
import { installService, realServiceHost, type ServiceSpec } from "../../src/cli/service.ts";

type Job =
  | { readonly kind: "install"; readonly spec: ServiceSpec }
  | { readonly kind: "prepare"; readonly options: Omit<PrepareOptions, "host" | "commands"> };

const job = JSON.parse(process.argv[2] ?? "") as Job;
// The fake manager is found on this PATH and nowhere else.
const env = { PATH: process.env.PATH ?? "", FAKE_LOG: process.env.FAKE_LOG, FAKE_KILL_AT: process.env.FAKE_KILL_AT };

if (job.kind === "install") await installService(job.spec, realServiceHost(job.spec.platform, env));
else await prepareServer({ ...job.options, host: realServiceHost("darwin", env), commands: () => Promise.resolve([]) });
