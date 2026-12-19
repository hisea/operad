// Test preload (scripts/check.ts): give each test file its own TMPDIR under the
// run's scratch, named after the file, so a leftover names the test that made it.
import { mkdirSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { CHECK_TEST_FILE_ENV } from "../check-env.ts";

const root = process.env.RUN_TESTS_TMPDIR_ROOT;
if (root !== undefined && root !== "") {
  const file = Bun.main;
  const fromCwd = relative(process.cwd(), file);
  const named = fromCwd.startsWith("..") ? join("outside", basename(file)) : fromCwd;
  const directory = join(root, named.replaceAll("\\", "__").replaceAll("/", "__"));
  mkdirSync(directory, { recursive: true });
  process.env.TMPDIR = directory;
  process.env[CHECK_TEST_FILE_ENV] = named;
}
