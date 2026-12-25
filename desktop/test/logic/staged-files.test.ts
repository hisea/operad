// The stage's own look for missing files, over this tree. It is here as well as
// with the packaging's tests (test/scripts/desktop-publish.test.ts): a change
// of the desktop alone runs the desktop's tests and not the server's.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { desktopFiles, isStagedFile, missingFiles } from "../../../scripts/desktop-package.ts";

test("the app of this tree misses no file once it is staged", () => {
  const root = resolve(import.meta.dir, "../../..");
  const files = desktopFiles(root).filter(isStagedFile);
  expect(files).toContain("desktop/app/App.tsx");
  // The pictures the app imports: the design folder is not staged, so these are the app's own copies.
  for (const picture of ["1-head", "1-bust", "2-head", "2-bust", "3-head", "3-bust"]) expect(files).toContain(`desktop/app/bots/bot-${picture}.png`);
  for (const picture of ["room", "agent-claude", "agent-codex", "agent-pi", "agent-other", "desk-machine", "pile-1", "pile-2", "pile-3", "folder-waits", "folder-failed", "bell-rings"]) expect(files).toContain(`desktop/app/room/${picture}.png`);
  expect(missingFiles(files, (file) => readFileSync(join(root, file), "utf8"))).toEqual([]);
});
