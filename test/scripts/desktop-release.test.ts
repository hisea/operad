import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { BUN_VERSION, noticesText, placeBun, reachablePackages, releaseProblems } from "../../scripts/desktop-release.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

/** A package folder with its manifest, and a licence file when `licence` is given. */
function writePackage(folder: string, manifest: Record<string, unknown>, licence?: string): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "package.json"), JSON.stringify(manifest));
  if (licence !== undefined) writeFileSync(join(folder, "LICENSE"), licence);
}

describe("the Bun of a release", () => {
  test.skipIf(process.platform === "win32")("given as a link, the program itself is copied", async () => {
    const root = await tempRoot();
    const program = join(root, "program");
    writeFileSync(program, `#!/bin/sh\necho ${BUN_VERSION}\n`);
    chmodSync(program, 0o755);
    symlinkSync(program, join(root, "link"));
    placeBun(join(root, "cache"), join(root, "bun"), join(root, "link"));
    expect(lstatSync(join(root, "bun")).isFile()).toBe(true);
  });

  test.skipIf(process.platform === "win32")("of another version is refused", async () => {
    const root = await tempRoot();
    const program = join(root, "program");
    writeFileSync(program, "#!/bin/sh\necho 0.0.1\n");
    chmodSync(program, 0o755);
    expect(() => placeBun(join(root, "cache"), join(root, "bun"), program)).toThrow(`not the pinned ${BUN_VERSION}`);
  });
});

describe("the packages of a release", () => {
  test("are those the roots reach, from each package's own folder first", async () => {
    const server = await tempRoot();
    const modules = join(server, "node_modules");
    writePackage(join(modules, "a"), { dependencies: { b: "1" }, peerDependencies: { "@s/peer": "1", absent: "1" } });
    writePackage(join(modules, "a", "node_modules", "b"), { optionalDependencies: { c: "1" } });
    writePackage(join(modules, "b"), {});
    writePackage(join(modules, "c"), {});
    writePackage(join(modules, "@s", "peer"), {});
    writePackage(join(modules, "unused"), {});
    const reached = [...reachablePackages(server, ["a"])].map((folder) => relative(modules, folder)).sort();
    expect(reached).toEqual(["@s/peer", "a", join("a", "node_modules", "b"), "c"]);
  });

  test("each get their licence in the notices; one with no file, the standard text of its licence", async () => {
    const server = await tempRoot();
    const modules = join(server, "node_modules");
    writePackage(join(modules, "with-file"), { name: "with-file", version: "1.0.0", license: "ISC" }, "The ISC text of with-file\n");
    writePackage(join(modules, "without"), { name: "without", version: "2.0.0", license: "MIT", author: { name: "An Author" } });
    const notices = noticesText(server, "bun's notices", ["the library's licence"]);
    for (const part of ["bun's notices", "the library's licence", "## with-file 1.0.0 (ISC)", "The ISC text of with-file", "## without 2.0.0 (MIT)", "author: An Author", "## The MIT licence", "Permission is hereby granted"]) {
      expect(notices).toContain(part);
    }
  });

  test("one with no licence file and no standard text stops the build", async () => {
    const server = await tempRoot();
    writePackage(join(server, "node_modules", "closed"), { name: "closed", version: "1.0.0", license: "SEE LICENSE IN README" });
    expect(() => noticesText(server, "", [])).toThrow("closed 1.0.0 has no licence file");
  });
});

describe("the check of a release app", () => {
  test.skipIf(process.platform !== "darwin")("finds the SDK that may not be shipped, and a folder of the building machine", async () => {
    const app = join(await tempRoot(), "fixture.app");
    const server = join(app, "Contents", "Resources", "server");
    writePackage(join(server, "node_modules", "@anthropic-ai", "claude-agent-sdk"), { name: "@anthropic-ai/claude-agent-sdk" });
    writeFileSync(join(server, "built-at"), "/builder/of/this/source.ts");
    const problems = releaseProblems(app, "-", ["/builder/of"]).join("\n");
    expect(problems).toContain("the Claude SDK is shipped");
    expect(problems).toContain("server/built-at names /builder/of, a folder of this machine");
  });
});
