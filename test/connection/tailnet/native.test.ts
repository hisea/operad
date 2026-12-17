import { afterAll, expect, test } from "bun:test";
import { chmodSync, closeSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createNativeBinding,
  ensurePrivateDirectory,
  openPrivateLog,
} from "../../../src/connection/tailnet/index.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratch(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function modeOf(path: string): number {
  return statSync(path).mode & 0o777;
}

test("a library that cannot load leaves no log fd behind", async () => {
  const root = scratch("tailscale-bad-library-");
  const before = readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").length;
  const binding = createNativeBinding({ nativeRoot: join(root, "native") });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await expect(
      binding.openNode({
        stateDir: join(root, "tailnet"),
        hostname: "operad-bad-library",
        logPath: join(root, "tailnet", "tailscale.log"),
      }),
    ).rejects.toThrow();
  }
  const after = readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").length;
  expect(after).toBe(before);
});

test("the state folder, log folder and log file are private to the owner", () => {
  const root = scratch("tailscale-modes-");
  const stateDir = join(root, "state");
  const logDir = join(root, "logs");
  ensurePrivateDirectory(stateDir);
  ensurePrivateDirectory(logDir);
  expect(modeOf(stateDir)).toBe(0o700);
  expect(modeOf(logDir)).toBe(0o700);

  const existingDir = join(root, "existing");
  mkdirSync(existingDir);
  chmodSync(existingDir, 0o755);
  ensurePrivateDirectory(existingDir);
  expect(modeOf(existingDir)).toBe(0o700);

  const logPath = join(logDir, "tailnet.log");
  closeSync(openPrivateLog(logPath));
  expect(modeOf(logPath)).toBe(0o600);
  chmodSync(logPath, 0o644);
  closeSync(openPrivateLog(logPath));
  expect(modeOf(logPath)).toBe(0o600);
});
