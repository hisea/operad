/** The model catalog asks the home's own pi, and its command runner runs where it is told. */

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createModelCatalog } from "../../src/agents/models.ts";
import { homePiPackageDir, PI_PACKAGE, PI_VERSION } from "../../src/agents/pi/pi-install.ts";
import { platformCommandRunner } from "../../src/agents/usage/index.ts";
import { systemClock } from "../../src/platform/index.ts";
import { manualClock } from "../manual-clock.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

test("with no pi on PATH, the home's pi is the one asked for its models", async () => {
  const root = await tempRoot();
  const home = join(root, "home");
  const dir = homePiPackageDir(home);
  mkdirSync(join(dir, "dist"), { recursive: true });
  const manifest = { name: PI_PACKAGE, version: PI_VERSION, exports: { ".": { import: "./dist/index.js" } }, bin: { pi: "dist/cli.js" } };
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "dist", "index.js"), "");
  writeFileSync(join(dir, "dist", "cli.js"), "");
  const ran: (readonly string[])[] = [];
  const asked = Promise.withResolvers<void>();
  const path = process.env.PATH;
  process.env.PATH = "";
  try {
    const catalog = createModelCatalog({
      log: () => undefined,
      clock: manualClock(),
      home,
      runner: {
        ...platformCommandRunner,
        run: async (argv) => {
          ran.push(argv);
          asked.resolve();
          return { ok: false, reason: "not run here" };
        },
      },
    });
    // Waiting says the program was found; with none there would be nothing to wait for.
    expect(catalog.read("pi")).toEqual({ kind: "waiting" });
    await asked.promise;
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  }
  expect(ran.map((argv) => [argv[0], argv.at(-2), argv.at(-1)])).toEqual([[process.execPath, join(dir, "dist", "cli.js"), "--list-models"]]);
});

test("the command runner runs a program that ends in the folder it is given", async () => {
  const root = realpathSync(await tempRoot());
  const ran = await platformCommandRunner.run([process.execPath, "-e", "console.log(process.cwd())"], 20_000, systemClock, root);
  expect(ran).toMatchObject({ ok: true, stdout: `${root}\n` });
});
