// `nsh test probe.test.tsx --target ios`: the real libtailscale in the simulator.
import { open, test } from "nsh/test";

test("a node starts inside the app and its local API answers", async () => {
  const app = await open("./App.tsx", { network: "live" });
  await app.press("id:start");
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("node started") || text.startsWith("failed")), { timeout: 60000 });
  console.log("probe:", JSON.stringify(app.texts()));
  if (!app.texts().some((text) => text.startsWith("node started"))) throw new Error("the node did not start");
});
