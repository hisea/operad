/**
 * Loaded before every test file (bunfig.toml): the machine's provider keys and
 * cloud sign-ins leave the environment, so no test reaches a real provider with
 * them. A test that needs one of these names sets it itself.
 * A child started with node:child_process, as the adapters do, sees this
 * environment; Bun.spawn without `env` hands on the startup one, so a test that
 * starts a real agent that way passes `env: { ...process.env }`.
 */

import { PROVIDER_NAMES } from "../src/agents/worker/environment.ts";

const provider = new Set(PROVIDER_NAMES.map((name) => name.toLowerCase()));

for (const name of Object.keys(process.env)) {
  if (provider.has(name.toLowerCase())) delete process.env[name];
}
