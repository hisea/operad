// Test-only harness opened by probe.test.tsx in the iOS Simulator to exercise
// the real iOS Security framework nsh-keychain backend and the real linked
// nsh-tailnet module lifecycle (start, 403 proxy guard, status, dropSession, logOut).
import { mount, signal, Text, View } from "nsh";
import { Keychain } from "nsh-keychain";
import { Tailnet } from "nsh-tailnet";
import { PollingTailnetBackend } from "../../desktop/src/logic/tailnet";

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

function SimulatorModulesApp() {
  const keychainResult = signal("keychain:idle");
  const tailnetResult = signal("tailnet:idle");
  const tailnetPhase = signal("tailnet-phase:stopped");
  let activeBackend: PollingTailnetBackend | undefined;
  let logOutFailure: unknown;

  const checkKeychain = (): void => {
    keychainResult.set("keychain:running");
    void runKeychainCheck().then(
      (ok) => keychainResult.set(ok),
      (error: unknown) => keychainResult.set(`keychain:err:${error instanceof Error ? error.message : String(error)}`),
    );
  };

  const startTailnet = async (): Promise<void> => {
    if (!Tailnet.isLinked()) throw new Error("libtailscale is not linked in simulator build");

    logOutFailure = undefined;
    const backend = new PollingTailnetBackend({
      start: (hostname, controlUrl) => Tailnet.start(hostname, controlUrl),
      status: () => Tailnet.status(),
      stop: () => Tailnet.stop(),
      logOut: async () => {
        try {
          await Tailnet.logOut();
        } catch (error) {
          logOutFailure = error;
          throw error;
        }
      },
      dropSession: () => Tailnet.dropSession(),
    });
    backend.onStateChange = (state) => {
      if ((state.state === "needsLogin" && state.loginUrl?.startsWith("https://") === true) || state.state === "running") {
        tailnetPhase.set("tailnet-phase:ready");
      } else if (state.state === "stopped") {
        tailnetPhase.set("tailnet-phase:stopped");
      }
    };
    backend.onStartFailure = (message) => {
      tailnetResult.set(`tailnet:err:${message}`);
    };
    activeBackend = backend;

    try {
      await backend.start({ hostname: "operad-sim-check", controlUrl: "https://controlplane.tailscale.com" });
      const proxy = await backend.proxy();
      if (!proxy.proxyUrl.startsWith("http://127.0.0.1:")) {
        throw new Error(`unexpected proxyUrl: ${proxy.proxyUrl}`);
      }
      if (proxy.secret.length !== 64) {
        throw new Error(`unexpected secret length: ${proxy.secret.length}`);
      }

      // Unauthorized loopback request (missing X-Operad-Tailnet-Secret) must receive 403.
      const refused = await fetch(`${proxy.proxyUrl}/v1/inbox`, { method: "GET" });
      if (refused.status !== 403) {
        throw new Error(`expected 403 without secret, got ${refused.status}`);
      }

      tailnetResult.set("tailnet:started");
    } catch (error) {
      await backend.stop().catch(() => undefined);
      activeBackend = undefined;
      throw error;
    }
  };

  const finishTailnet = async (): Promise<void> => {
    const backend = activeBackend;
    activeBackend = undefined;
    try {
      // dropSession and logOut must succeed cleanly and return status to Stopped.
      await Tailnet.dropSession();
      if (backend !== undefined) {
        await backend.logOut();
        if (logOutFailure !== undefined) throw logOutFailure;
      } else {
        await Tailnet.logOut();
      }
      const stopped = await Tailnet.status();
      if (stopped.backendState !== "Stopped") {
        throw new Error(`expected Stopped after logOut, got ${stopped.backendState}`);
      }
      tailnetResult.set("tailnet:ok");
    } catch (error) {
      await (backend !== undefined ? backend.stop() : Tailnet.stop()).catch(() => undefined);
      throw error;
    }
  };

  const onStartTailnet = (): void => {
    tailnetResult.set("tailnet:starting");
    tailnetPhase.set("tailnet-phase:starting");
    void startTailnet().catch((error: unknown) => {
      tailnetResult.set(`tailnet:err:${error instanceof Error ? error.message : String(error)}`);
    });
  };

  const onFinishTailnet = (): void => {
    tailnetResult.set("tailnet:finishing");
    void finishTailnet().catch((error: unknown) => {
      tailnetResult.set(`tailnet:err:${error instanceof Error ? error.message : String(error)}`);
    });
  };

  return (
    <View class="flex-1 justify-center gap-4 bg-ground p-6">
      <View role="button" testID="check-keychain" onPress={checkKeychain} class="h-11 items-center justify-center rounded-(--radius) bg-pri">
        <Text class="text-onpri">check-keychain</Text>
      </View>
      <Text testID="keychain-result" class="text-sm text-ink">
        {keychainResult()}
      </Text>
      <View role="button" testID="start-tailnet" onPress={onStartTailnet} class="h-11 items-center justify-center rounded-(--radius) bg-pri">
        <Text class="text-onpri">start-tailnet</Text>
      </View>
      <View role="button" testID="finish-tailnet" onPress={onFinishTailnet} class="h-11 items-center justify-center rounded-(--radius) bg-pri">
        <Text class="text-onpri">finish-tailnet</Text>
      </View>
      <Text testID="tailnet-phase" class="text-sm text-ink">
        {tailnetPhase()}
      </Text>
      <Text testID="tailnet-result" class="text-sm text-ink">
        {tailnetResult()}
      </Text>
    </View>
  );
}

mount(SimulatorModulesApp);
