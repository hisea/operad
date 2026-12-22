// The phone app packaged for the simulator holds all four icons under the names the code asks the system for.
// A packaging test belongs to the release: scripts/verify-ios-nsh.sh packages the app and runs this by its path only
// with OPERAD_PACKAGE_TEST=1. It is not part of the server's suite, which builds no app.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { missingIcons } from "../ios-nsh.ts";

const APP = join(import.meta.dir, "..", "..", "ios", "app", ".nsh", "out", "operad.app");

test("the packaged app holds the dark icon as its own and the three other looks as alternate icons, under signature", async () => {
  expect(await missingIcons(APP)).toEqual([]);
  // Added before nsh signed: the signature covers what is there now.
  const verify = Bun.spawn(["codesign", "--verify", "--strict", APP], { stdout: "inherit", stderr: "inherit" });
  expect(await verify.exited).toBe(0);
});
