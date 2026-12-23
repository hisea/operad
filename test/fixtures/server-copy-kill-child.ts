#!/usr/bin/env bun
/**
 * A child process for the server copy crash test: it copies a server and kills
 * itself when the copy is written and has no name yet.
 */
import { installCopy } from "../../src/cli/app-server.ts";

const [from, into, version] = process.argv.slice(2);
if (from === undefined || into === undefined || version === undefined) {
  process.stderr.write("usage: server-copy-kill-child <from> <into> <version>\n");
  process.exit(2);
}
installCopy(from, into, version, {
  beforeRename: () => {
    process.kill(process.pid, "SIGKILL");
  },
});
process.stderr.write("the copy was named without the process being killed\n");
process.exit(3);
