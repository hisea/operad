// How the app runs `operad` from a packaged app with Finder's short PATH (src/logic/launchpath.ts).
import { expect, test } from "bun:test";
import { operadCommand } from "../../src/logic/launchpath";

test("a packaged app runs operad through env with the PATH stored when it was packaged", () => {
  expect(operadCommand(["serve", "install"], "/opt/me/.bun/bin:/usr/bin:/bin")).toEqual({
    command: "/usr/bin/env",
    args: ["PATH=/opt/me/.bun/bin:/usr/bin:/bin", "operad", "serve", "install"],
  });
});

test("a relative or empty folder of the stored PATH is left out", () => {
  expect(operadCommand(["serve"], "rel:.::/opt/me/.bun/bin")).toEqual({ command: "/usr/bin/env", args: ["PATH=/opt/me/.bun/bin", "operad", "serve"] });
});

test("a run from source, with no stored PATH, runs operad on the host's PATH", () => {
  expect(operadCommand(["serve", "token"], undefined)).toEqual({ command: "operad", args: ["serve", "token"] });
  expect(operadCommand(["serve"], "rel:.")).toEqual({ command: "operad", args: ["serve"] });
});
