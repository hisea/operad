// Simulator test (`nsh test probe.test.tsx --target ios`):
// runs with the real libtailscale static archive (`libtailscale_ios_sim_arm64.a`)
// and verifies the node starts in-process, reports its state and login URL,
// and stops cleanly.
import { open, test } from "nsh/test";

test("the tailnet node starts in the simulator, reports its state, and stops cleanly", async () => {
  const app = await open("./App.tsx", { network: "live" });

  // Initially stopped.
  await app.waitUntil(() => app.texts().includes("stopped"), { timeout: 10000 });

  // Start the node via the UI button.
  await app.press("id:tailnet-toggle");

  // Wait for libtailscale's in-memory LocalAPI (tailscale_status_json) to report
  // needs login (with a Tailscale login URL) or running.
  await app.waitUntil(
    () => {
      const texts = app.texts();
      const needsLogin = texts.includes("needs login") && texts.some((line) => line.startsWith("https://"));
      const running = texts.some((line) => line === "running" || line.startsWith("running · "));
      return needsLogin || running;
    },
    { timeout: 60000 },
  );

  const texts = app.texts();
  const state = texts.find((line) => line === "needs login" || line === "running" || line.startsWith("running · "));
  const hasLoginUrl = texts.some((line) => line.startsWith("https://"));
  console.log("tailnet-probe simulator:", JSON.stringify({ state, hasLoginUrl }));

  // Stop the node via the UI button and verify it returns to stopped.
  await app.press("id:tailnet-toggle");
  await app.waitUntil(() => app.texts().includes("stopped"), { timeout: 15000 });
});
