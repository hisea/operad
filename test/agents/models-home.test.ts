/** The model catalog asks the home's own pi, and its command runner runs where it is told. */

import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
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

test("a pi on PATH that does not run is passed over for the home's pi, as for the login check", async () => {
  const root = await tempRoot();
  const home = join(root, "home");
  const dir = homePiPackageDir(home);
  mkdirSync(join(dir, "dist"), { recursive: true });
  const manifest = { name: PI_PACKAGE, version: PI_VERSION, exports: { ".": { import: "./dist/index.js" } }, bin: { pi: "dist/cli.js" } };
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "dist", "index.js"), "");
  const table = "provider model context max-out thinking images\ngoogle gemini-x 1M 1K yes yes\n";
  writeFileSync(join(dir, "dist", "cli.js"), `if (process.argv.includes("--list-models")) process.stdout.write(${JSON.stringify(table)});\n`);
  // A wrapper that is no pi package, whose interpreter is not there.
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "pi"), "#!/bin/sh\nexit 127\n");
  chmodSync(join(bin, "pi"), 0o755);
  // The shell the commands are run through, and nothing else of this machine.
  symlinkSync("/bin/sh", join(bin, "sh"));
  const path = process.env.PATH;
  process.env.PATH = bin;
  try {
    const catalog = createModelCatalog({ log: () => undefined, clock: systemClock, home });
    const listed = new Promise<void>((resolve) => catalog.watch?.(resolve));
    expect(catalog.read("pi")).toEqual({ kind: "waiting" });
    await listed;
    expect(catalog.read("pi")).toEqual({ kind: "listed", models: [{ value: "google/gemini-x" }] });
    await catalog.close?.();
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  }
});

test("a new pi release is asked for its models again", async () => {
  const root = await tempRoot();
  const agent = join(root, ".pi", "agent");
  const launcher = join(agent, "bin", "pi");
  mkdirSync(join(agent, "bin"), { recursive: true });
  writeFileSync(launcher, "#!/bin/sh\nexit 1\n");
  chmodSync(launcher, 0o755);
  const writeRelease = (version: string): void => {
    const dir = join(agent, "install", "releases", version, "node_modules", PI_PACKAGE);
    mkdirSync(join(dir, "dist", "bundle"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: PI_PACKAGE,
        version,
        exports: { ".": { import: "./dist/index.js" } },
        bin: { pi: "dist/bundle/cli.js" },
      }),
    );
    writeFileSync(join(dir, "dist", "index.js"), "");
    writeFileSync(join(dir, "dist", "bundle", "cli.js"), "#!/usr/bin/env node\n");
  };
  writeRelease("1.5.0");
  mkdirSync(join(agent, "install"), { recursive: true });
  writeFileSync(join(agent, "install", "current-version"), "1.5.0\n");
  const bin = join(root, "bin");
  mkdirSync(bin);
  symlinkSync(launcher, join(bin, "pi"));
  const ran: string[][] = [];
  let asked = 0;
  const waiters = new Map<number, () => void>();
  const called = (at: number): Promise<void> =>
    asked >= at ? Promise.resolve() : new Promise<void>((resolve) => waiters.set(at, resolve));
  const path = process.env.PATH;
  process.env.PATH = bin;
  try {
    const catalog = createModelCatalog({
      log: () => undefined,
      clock: manualClock(),
      home: join(root, "operad-home"),
      runner: {
        ...platformCommandRunner,
        run: (argv) => {
          ran.push([...argv]);
          asked += 1;
          waiters.get(asked)?.();
          return Promise.resolve({
            ok: true,
            stdout: "provider model context max-out thinking images\ngoogle gemini-2.5-flash 1M 65K yes yes\n",
          });
        },
      },
    });
    expect(catalog.read("pi")).toEqual({ kind: "waiting" });
    await called(1);
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(catalog.read("pi")).toEqual({ kind: "listed", models: [{ value: "google/gemini-2.5-flash" }] });
    writeRelease("1.6.0");
    writeFileSync(join(agent, "install", "current-version"), "1.6.0\n");
    expect(catalog.read("pi")).toEqual({ kind: "waiting" });
    await called(2);
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(catalog.read("pi")).toEqual({ kind: "listed", models: [{ value: "google/gemini-2.5-flash" }] });
    expect(ran).toHaveLength(2);
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  }
});

test("the command runner runs a program that ends in the folder it is given", async () => {
  const root = realpathSync(await tempRoot());
  const ran = await platformCommandRunner.run([process.execPath, "-e", "console.log(process.cwd())"], 20_000, systemClock, root);
  expect(ran).toMatchObject({ ok: true, stdout: `${root}\n` });
});
