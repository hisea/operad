// Simulator tests (`nsh test probe.test.tsx --target ios`):
// 1. Exercises the probe app UI with the real libtailscale static archive.
// 2. Exercises the real iOS Security framework nsh-keychain backend and the
//    real nsh-tailnet lifecycle (start, 403 proxy guard, status, dropSession, logOut).
import { open, test } from "nsh/test";

test("the tailnet node starts in the simulator, reports its state, and stops cleanly", async () => {
  const app = await open("./App.tsx", { network: "live" });

  // Initially stopped.
  await app.waitUntil(() => app.texts().includes("Stopped"), { timeout: 10000 });

  // Start the node via the UI button.
  await app.press("id:tailnet-toggle");

  // Wait for libtailscale's in-memory LocalAPI (tailscale_status_json) to report
  // needs login (with a Tailscale login URL) or running.
  await app.waitUntil(
    () => {
      const texts = app.texts();
      const needsLogin = texts.includes("Needs login") && texts.some((line) => line.startsWith("https://"));
      const running = texts.some((line) => line === "Running" || line.startsWith("Running · "));
      return needsLogin || running;
    },
    { timeout: 60000 },
  );

  const texts = app.texts();
  const state = texts.find((line) => line === "Needs login" || line === "Running" || line.startsWith("Running · "));
  const hasLoginUrl = texts.some((line) => line.startsWith("https://"));
  console.log("tailnet-probe simulator:", JSON.stringify({ state, hasLoginUrl }));

  // Stop the node via the UI button and verify it returns to stopped.
  await app.press("id:tailnet-toggle");
  await app.waitUntil(() => app.texts().includes("Stopped"), { timeout: 15000 });
});

test("real iOS keychain (get/set/delete/not-found/errors) and nsh-tailnet lifecycle (403 guard/dropSession/logOut) work in simulator", async () => {
  const app = await open("./simulator-modules.tsx", { network: "live" });

  await app.press("id:check-keychain");
  await app.waitUntil(
    () => app.texts().some((line) => line === "keychain:ok" || line.startsWith("keychain:err:")),
    { timeout: 15000 },
  );
  const keychainLine = app.texts().find((line) => line.startsWith("keychain:"));
  if (keychainLine !== "keychain:ok") {
    throw new Error(`iOS keychain simulator check failed: ${String(keychainLine)}`);
  }

  await app.press("id:start-tailnet");
  await app.waitUntil(
    () => app.texts().some((line) => line === "tailnet:started" || line.startsWith("tailnet:err:")),
    { timeout: 15000 },
  );
  const startedLine = app.texts().find((line) => line.startsWith("tailnet:"));
  if (startedLine !== "tailnet:started") {
    throw new Error(`iOS tailnet start simulator check failed: ${String(startedLine)}`);
  }

  await app.waitUntil(
    () => app.texts().some((line) => line === "tailnet-phase:ready" || line.startsWith("tailnet:err:")),
    { timeout: 60000 },
  );
  const readyError = app.texts().find((line) => line.startsWith("tailnet:err:"));
  if (readyError !== undefined) {
    throw new Error(`iOS tailnet status simulator check failed: ${readyError}`);
  }

  await app.press("id:finish-tailnet");
  await app.waitUntil(
    () => app.texts().some((line) => line === "tailnet:ok" || line.startsWith("tailnet:err:")),
    { timeout: 15000 },
  );
  const tailnetLine = app.texts().find((line) => line.startsWith("tailnet:"));
  if (tailnetLine !== "tailnet:ok") {
    throw new Error(`iOS tailnet lifecycle simulator check failed: ${String(tailnetLine)}`);
  }
});
