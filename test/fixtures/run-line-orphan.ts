#!/usr/bin/env bun
/**
 * A host for one `runLine` call that the test kills before the line ends. The
 * line writes the sentinel's pid and waits for a release file; the test kills
 * this process, then writes the release so the sentinel reaches its post-line
 * loop and finds its parent gone. It also records the line's own pid beside
 * the sentinel's, as `<pid file>.line`.
 */
import { runLine } from "../../src/platform/index.ts";
import { waitLine } from "./wait-line.ts";
import { initialParent } from "./waiting.ts";

const [root, pidFile, release] = process.argv.slice(2);
if (root === undefined || pidFile === undefined || release === undefined) {
  console.error("usage: run-line-orphan <cwd> <pid file> <release file>");
  process.exit(2);
}

// The line, and with it this host, ends with the folder or the test that started it.
await runLine({
  line: `echo $$ > '${pidFile}.line'; echo $PPID > '${pidFile}'; ${waitLine(release, initialParent)}`,
  cwd: root,
  signal: new AbortController().signal,
});
