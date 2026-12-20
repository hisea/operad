#!/usr/bin/env bun
// A child process for the settings change crash test. It stores a change and
// is killed either the moment anything appends the change's index fact on its
// own (between the change and its index when the two are separate writes) or
// right after the change is stored.
import {
  openStore,
  recordSettingsChange,
  type AppendOptions,
  type NewFact,
  type Store,
} from "../../src/index.ts";

const [storePath, id] = process.argv.slice(2);
if (storePath === undefined || id === undefined) {
  process.stderr.write("usage: settings-record-kill-child <store> <id>\n");
  process.exit(2);
}

const opened = openStore({ path: storePath, follow: false });
const store: Store = new Proxy(opened, {
  get(target, key) {
    if (key === "append") {
      return (facts: readonly NewFact[], options?: AppendOptions) => {
        if (facts.some((fact) => fact.kind === "projects:settings-change")) process.kill(process.pid, "SIGKILL");
        return target.append(facts, options);
      };
    }
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  },
});
recordSettingsChange(store, { id, project: "p", chat: "project-p", beforeHash: "h", after: "after" });
// The change is stored: the child is killed right after, with the store still open.
process.kill(process.pid, "SIGKILL");
