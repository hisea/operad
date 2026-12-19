/** macOS only: `operad serve install` loads a real LaunchAgent under a unique label; the server answers; it is unloaded. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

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

/** Reads the address a serve bound on port 0 after it wrote its run file. */
async function waitForServeUrl(home: string): Promise<string> {
  const path = join(home, "serve.json");
  await waitForFile(path);
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("serve.json is not an object");
  }
  const url = Reflect.get(parsed, "url");
  if (typeof url !== "string") throw new Error("serve.json has no url");
  return url;
}

describe.skipIf(process.platform !== "darwin")("operad serve as a LaunchAgent", () => {
  test("install loads it, the server answers, doctor sees it, stop and uninstall unload it", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const label = `io.operad.test.${crypto.randomUUID()}`;
    const env = {
      OPERAD_HOME: home,
      OPERAD_PORT: "0",
      OPERAD_SERVICE_LABEL: label,
      OPERAD_SERVICE_DIR: join(root, "agents"),
    };
    const plist = join(root, "agents", `${label}.plist`);
    try {
      const installed = await operad(["serve", "install"], env);
      expect(installed.err).toBe("");
      expect(installed.code).toBe(0);
      expect(existsSync(plist)).toBe(true);
      const url = await waitForServeUrl(home);
      await waitForAnswer(url);

      const doctor = await operad(["doctor"], env);
      expect(doctor.out).toContain("ok   service: installed, running");
      expect(doctor.out).toContain("is held by this serve");

      const stopped = await operad(["serve", "stop"], env);
      expect(stopped.code).toBe(0);
      expect(await answers(url)).toBe(false);
      // Stopped is not removed: the agent starts again with a restart.
      const restarted = await operad(["serve", "restart"], env);
      expect(restarted.code).toBe(0);
      const restartedUrl = await waitForServeUrl(home);
      await waitForAnswer(restartedUrl);
      expect(await answers(url)).toBe(false);
    } finally {
      const removed = await operad(["serve", "uninstall"], env);
      expect(removed.code).toBe(0);
    }
    expect(existsSync(plist)).toBe(false);
  });
});
