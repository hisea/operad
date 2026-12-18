// Test-only harness opened by probe.test.tsx in the iOS Simulator to exercise
// the real iOS Security framework nsh-keychain backend and the real linked
// nsh-tailnet module lifecycle (start, 403 proxy guard, status, dropSession, logOut).
import { mount, signal, Text, View } from "nsh";
import { Keychain } from "nsh-keychain";
import { Tailnet } from "nsh-tailnet";

const TEST_SERVICE = "io.operad.ios.tailnetprobe.simtest";
const TEST_ACCOUNT = "sim-token";

async function expectReject(action: () => Promise<unknown>, expected: string): Promise<void> {
  try {
    await action();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message !== expected) {
      throw new Error(`expected rejection "${expected}", got "${message}"`);
    }
    return;
  }
  throw new Error(`expected rejection "${expected}", but call resolved`);
}

async function runKeychainCheck(): Promise<string> {
  await Keychain.delete(TEST_SERVICE, TEST_ACCOUNT);
  const missing = await Keychain.get(TEST_SERVICE, TEST_ACCOUNT);
  if (missing !== null) throw new Error(`expected null for missing item, got ${String(missing)}`);

  await Keychain.set(TEST_SERVICE, TEST_ACCOUNT, "first-token");
  const first = await Keychain.get(TEST_SERVICE, TEST_ACCOUNT);
  if (first !== "first-token") throw new Error(`expected first-token, got ${String(first)}`);

  await Keychain.set(TEST_SERVICE, TEST_ACCOUNT, "second-token");
  const second = await Keychain.get(TEST_SERVICE, TEST_ACCOUNT);
  if (second !== "second-token") throw new Error(`expected second-token, got ${String(second)}`);

  await Keychain.delete(TEST_SERVICE, TEST_ACCOUNT);
  const afterDelete = await Keychain.get(TEST_SERVICE, TEST_ACCOUNT);
  if (afterDelete !== null) throw new Error(`expected null after delete, got ${String(afterDelete)}`);

  // Deleting an absent item must succeed.
  await Keychain.delete(TEST_SERVICE, TEST_ACCOUNT);

  // Empty service/account exercises the failure path and fixed error texts.
  await expectReject(() => Keychain.get("", TEST_ACCOUNT), "the keychain could not be read");
  await expectReject(() => Keychain.set("", TEST_ACCOUNT, "leaked-secret"), "the keychain could not be written");
  await expectReject(() => Keychain.delete("", TEST_ACCOUNT), "the keychain item could not be removed");

  return "keychain:ok";
}

async function runTailnetCheck(): Promise<string> {
  if (!Tailnet.isLinked()) throw new Error("libtailscale is not linked in simulator build");

  const proxy = await Tailnet.start("operad-sim-check", "https://controlplane.tailscale.com");
  if (!proxy.proxyUrl.startsWith("http://127.0.0.1:")) {
    throw new Error(`unexpected proxyUrl: ${proxy.proxyUrl}`);
  }
  if (proxy.secret.length !== 64) {
    throw new Error(`unexpected secret length: ${proxy.secret.length}`);
  }

  try {
    // Unauthorized loopback request (missing X-Operad-Tailnet-Secret) must receive 403.
    const refused = await fetch(`${proxy.proxyUrl}/v1/inbox`, { method: "GET" });
    if (refused.status !== 403) {
      throw new Error(`expected 403 without secret, got ${refused.status}`);
    }

    // Wait for status to report NeedsLogin (with https:// authUrl) or Running.
    let reached = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const current = await Tailnet.status();
      if (
        (current.backendState === "NeedsLogin" && typeof current.authUrl === "string" && current.authUrl.startsWith("https://")) ||
        current.backendState === "Running"
      ) {
        reached = true;
        break;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
    }
    if (!reached) throw new Error("node did not reach NeedsLogin or Running");

    // dropSession and logOut must succeed cleanly and return status to Stopped.
    await Tailnet.dropSession();
    await Tailnet.logOut();
    const stopped = await Tailnet.status();
    if (stopped.backendState !== "Stopped") {
      throw new Error(`expected Stopped after logOut, got ${stopped.backendState}`);
    }
  } finally {
    await Tailnet.stop().catch(() => undefined);
  }

  return "tailnet:ok";
}

function SimulatorModulesApp() {
  const keychainResult = signal("keychain:idle");
  const tailnetResult = signal("tailnet:idle");

  const checkKeychain = (): void => {
    keychainResult.set("keychain:running");
    void runKeychainCheck().then(
      (ok) => keychainResult.set(ok),
      (error: unknown) => keychainResult.set(`keychain:err:${error instanceof Error ? error.message : String(error)}`),
    );
  };

  const checkTailnet = (): void => {
    tailnetResult.set("tailnet:running");
    void runTailnetCheck().then(
      (ok) => tailnetResult.set(ok),
      (error: unknown) => tailnetResult.set(`tailnet:err:${error instanceof Error ? error.message : String(error)}`),
    );
  };

  return (
    <View class="flex-1 justify-center gap-4 bg-ground p-6">
      <View role="button" testID="check-keychain" onPress={checkKeychain} class="h-11 items-center justify-center rounded-(--radius) bg-pri">
        <Text class="text-onpri">check-keychain</Text>
      </View>
      <Text testID="keychain-result" class="text-sm text-ink">
        {keychainResult()}
      </Text>
      <View role="button" testID="check-tailnet" onPress={checkTailnet} class="h-11 items-center justify-center rounded-(--radius) bg-pri">
        <Text class="text-onpri">check-tailnet</Text>
      </View>
      <Text testID="tailnet-result" class="text-sm text-ink">
        {tailnetResult()}
      </Text>
    </View>
  );
}

mount(SimulatorModulesApp);
