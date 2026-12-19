import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join, relative } from "node:path";
import { findOnPath, isDesktopWrapper } from "../../src/platform/index.ts";
import { cleanupTempRoots, tempRootSync } from "../support.ts";

afterAll(cleanupTempRoots);

const WRAPPER = '#!/bin/sh\n# operad-desktop wrapper\nexec bun cli.js "$@"\n';
const SCRIPT = '#!/bin/sh\nexec bun cli.js "$@"\n';

/** A new directory that holds an executable `pi` with this text. */
function bin(root: string, text: string): string {
  const directory = mkdtempSync(join(root, "bin-"));
  writeFileSync(join(directory, "pi"), text);
  chmodSync(join(directory, "pi"), 0o755);
  return directory;
}

describe("the desktop app's wrapper", () => {
  test("is a file whose first two lines are exactly the mark", () => {
    const root = tempRootSync("path-program-");
    for (const text of [WRAPPER, "#!/bin/sh\n# operad-desktop wrapper\n", "#!/bin/sh\n# operad-desktop wrapper"]) {
      expect(isDesktopWrapper(join(bin(root, text), "pi"))).toBe(true);
    }
    for (const text of [
      SCRIPT,
      "",
      "#!/bin/bash\n# operad-desktop wrapper\n",
      "#!/bin/sh\n\n# operad-desktop wrapper\n",
      "#!/bin/sh\n# operad-desktop wrapper of mine\n",
      "#!/bin/sh\r\n# operad-desktop wrapper\r\n",
    ]) {
      expect(isDesktopWrapper(join(bin(root, text), "pi"))).toBe(false);
    }
  });

  test("is known through a symlink, and neither a directory nor a missing file is one", () => {
    const root = tempRootSync("path-program-");
    const link = join(mkdtempSync(join(root, "link-")), "pi");
    symlinkSync(join(bin(root, WRAPPER), "pi"), link);
    expect(isDesktopWrapper(link)).toBe(true);
    expect(isDesktopWrapper(root)).toBe(false);
    expect(isDesktopWrapper(join(root, "nowhere"))).toBe(false);
  });
});

describe("a program looked up past the wrapper", () => {
  test("is the next one on PATH, named by its full path", () => {
    const root = tempRootSync("path-program-");
    const real = bin(root, SCRIPT);
    const path = [bin(root, WRAPPER), bin(root, WRAPPER), real].join(delimiter);
    expect(findOnPath("pi", path)).toEqual({ path: join(real, "pi"), pastWrapper: true });
  });

  test("is none when PATH has only wrappers", () => {
    const root = tempRootSync("path-program-");
    expect(findOnPath("pi", [bin(root, WRAPPER), bin(root, WRAPPER)].join(delimiter))).toBeUndefined();
  });

  test("is the first one when no wrapper comes before it", () => {
    const root = tempRootSync("path-program-");
    const real = bin(root, SCRIPT);
    expect(findOnPath("pi", [real, bin(root, WRAPPER)].join(delimiter))).toEqual({
      path: join(real, "pi"),
      pastWrapper: false,
    });
    expect(findOnPath("pi", mkdtempSync(join(root, "empty-")))).toBeUndefined();
  });

  test("reads a relative directory of PATH from the folder given", () => {
    const root = tempRootSync("path-program-");
    const wrapper = bin(root, WRAPPER);
    const real = bin(root, SCRIPT);
    const path = [relative(root, wrapper), relative(root, real)].join(delimiter);
    expect(findOnPath("pi", path, root)).toEqual({ path: join(real, "pi"), pastWrapper: true });
  });
});
