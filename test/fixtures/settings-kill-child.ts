#!/usr/bin/env bun
/**
 * A child process for the settings change crash test. It applies the person's
 * answer to a stored change and kills itself after the answer is stored and
 * before the file is written.
 */
import { decideSettingsChange, getSettingsChange, openStore } from "../../src/index.ts";

const [storePath, file, id] = process.argv.slice(2);
if (storePath === undefined || file === undefined || id === undefined) {
  process.stderr.write("usage: settings-kill-child <store> <file> <change id>\n");
  process.exit(2);
}

const store = openStore({ path: storePath, follow: false });
const record = getSettingsChange(store, id);
if (record === undefined) {
  process.stderr.write(`no change ${id}\n`);
  process.exit(2);
}
decideSettingsChange(
  {
    store,
    file: () => file,
    beforeWrite: () => {
      process.kill(process.pid, "SIGKILL");
    },
  },
  record,
  true,
);
process.stderr.write("the change was written without being killed\n");
process.exit(3);
