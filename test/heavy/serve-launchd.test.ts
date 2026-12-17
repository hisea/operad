/** macOS only: `operad serve install` loads a real LaunchAgent under a unique label; the server answers; it is unloaded. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const BIN = join(import.meta.dir, "../../bin/operad.ts");

async function operad(args: readonly string[], env: Record<string, string>) {
  const child = Bun.spawn({
    cmd: [process.execPath, BIN, ...args],
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out, err, code };
}

async function answers(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { method: "POST" })).status === 401;
  } catch {
    return false;
  }
}

/** Asks again until the server answers; the timer only bounds the wait. */
async function waitForAnswer(url: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!(await answers(url))) {
    if (Date.now() > deadline) throw new Error("the server did not answer");
  }
}

describe.skipIf(process.platform !== "darwin")("operad serve as a LaunchAgent", () => {
  test("install loads it, the server answers, doctor sees it, stop and uninstall unload it", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const label = `io.operad.test.${crypto.randomUUID()}`;
    const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
    const port = probe.port ?? 0;
    await probe.stop(true);
    const env = {
      OPERAD_HOME: home,
      OPERAD_PORT: String(port),
      OPERAD_SERVICE_LABEL: label,
      OPERAD_SERVICE_DIR: join(root, "agents"),
    };
    const plist = join(root, "agents", `${label}.plist`);
    try {
      const installed = await operad(["serve", "install"], env);
      expect(installed.err).toBe("");
      expect(installed.code).toBe(0);
      expect(existsSync(plist)).toBe(true);
      await waitForAnswer(`http://127.0.0.1:${port}/mcp`);

      const doctor = await operad(["doctor"], env);
      expect(doctor.out).toContain("ok   service: installed, running");
      expect(doctor.out).toContain("is held by this serve");

      const stopped = await operad(["serve", "stop"], env);
      expect(stopped.code).toBe(0);
      expect(await answers(`http://127.0.0.1:${port}/mcp`)).toBe(false);
      // Stopped is not removed: the agent starts again with a restart.
      const restarted = await operad(["serve", "restart"], env);
      expect(restarted.code).toBe(0);
      await waitForAnswer(`http://127.0.0.1:${port}/mcp`);
    } finally {
      const removed = await operad(["serve", "uninstall"], env);
      expect(removed.code).toBe(0);
    }
    expect(existsSync(plist)).toBe(false);
    expect(await answers(`http://127.0.0.1:${port}/mcp`)).toBe(false);
  });
});
