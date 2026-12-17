import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeBinding } from "../../../src/connection/tailnet/index.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("a library that cannot load leaves no log fd behind", async () => {
  const root = mkdtempSync(join(tmpdir(), "tailscale-bad-library-"));
  roots.push(root);
  const before = readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").length;
  const previous = process.env.OPERAD_TAILSCALE_LIB;
  process.env.OPERAD_TAILSCALE_LIB = join(root, "missing-library");
  try {
    const binding = createNativeBinding();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        binding.openNode({
          stateDir: join(root, "tailnet"),
          hostname: "operad-bad-library",
          logPath: join(root, "tailnet", "tailscale.log"),
        }),
      ).rejects.toThrow();
    }
  } finally {
    if (previous === undefined) delete process.env.OPERAD_TAILSCALE_LIB;
    else process.env.OPERAD_TAILSCALE_LIB = previous;
  }
  const after = readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").length;
  expect(after).toBe(before);
});
