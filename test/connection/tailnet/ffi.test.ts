import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  findLibraryPath,
  libraryMissingMessage,
  platformIsShipped,
  tailscaleIsSupported,
} from "../../../src/connection/tailnet/index.ts";
import { cleanupTempRoots, tempRoot } from "../../support.ts";

afterAll(cleanupTempRoots);

test("the host platform names the library file and which targets ship", () => {
  expect(platformIsShipped("darwin", "arm64")).toBe(true);
  expect(platformIsShipped("darwin", "x64")).toBe(true);
  expect(platformIsShipped("linux", "x64")).toBe(true);
  expect(platformIsShipped("linux", "arm64")).toBe(true);
  expect(platformIsShipped("linux", "ia32")).toBe(false);
  expect(tailscaleIsSupported("darwin")).toBe(true);
  expect(tailscaleIsSupported("linux")).toBe(true);
  expect(tailscaleIsSupported("win32")).toBe(false);
});

test("the library comes from the matching native directory", async () => {
  const root = await tempRoot();
  const native = join(root, "native");
  const directory = join(native, "linux-x64");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "libtailscale.so"), "");
  expect(
    findLibraryPath({
      platform: "linux",
      arch: "x64",
      nativeRoot: native,
    }),
  ).toBe(join(directory, "libtailscale.so"));
  expect(
    findLibraryPath({
      platform: "linux",
      arch: "arm64",
      nativeRoot: native,
    }),
  ).toBeUndefined();
});

test("OPERAD_TAILSCALE_LIB has no effect on where the library is found", async () => {
  const root = await tempRoot();
  const native = join(root, "native");
  const previous = process.env.OPERAD_TAILSCALE_LIB;
  process.env.OPERAD_TAILSCALE_LIB = join(root, "elsewhere", "libtailscale.so");
  try {
    expect(findLibraryPath({ platform: "linux", arch: "x64", nativeRoot: native })).toBeUndefined();
    const directory = join(native, "linux-x64");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "libtailscale.so"), "");
    expect(findLibraryPath({ platform: "linux", arch: "x64", nativeRoot: native })).toBe(
      join(directory, "libtailscale.so"),
    );
  } finally {
    if (previous === undefined) delete process.env.OPERAD_TAILSCALE_LIB;
    else process.env.OPERAD_TAILSCALE_LIB = previous;
  }
});

test("a platform with no shipped library says it is not available there yet", () => {
  expect(
    findLibraryPath({
      platform: "win32",
      arch: "x64",
    }),
  ).toBeUndefined();
  expect(libraryMissingMessage("win32")).toContain("not available on Windows yet");
  expect(libraryMissingMessage("linux")).toContain("not built");
  expect(libraryMissingMessage("linux")).toContain("bash scripts/build-libtailscale.sh");
  expect(libraryMissingMessage("linux", "ia32")).toContain("no tailscale library ships for linux ia32");
});
