// `scripts/verify-desktop.sh` runs each test from this folder with a PATH of
// its own (`--filter`): a relative folder, the current folder and an empty
// entry, then absolute folders, with abs/ among them for the first test and
// not for the second. Each of rel/, . and abs/ holds an `operad` that says
// which it is. Only the one in an absolute folder may run.
import { expect, open, test } from "nsh/test";

test("runs operad from the PATH's absolute folders only, passing over relative and empty ones", async () => {
  const app = await open("./App.tsx", { platform: "macos" });
  await app.press("Run operad");
  await app.waitUntil(() => !app.texts().includes("not run"));
  expect(app.texts()).toContain("ran: absolute serve install");
});

test("finds no operad when only relative and empty PATH entries have one", async () => {
  const app = await open("./App.tsx", { platform: "macos" });
  await app.press("Run operad");
  await app.waitUntil(() => !app.texts().includes("not run"));
  expect(app.texts()).toContain("not found");
});
