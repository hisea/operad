import { afterAll, expect, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Store } from "../../../src/index.ts";
import type { TailscaleBinding } from "../../../src/connection/tailnet/index.ts";
import {
  CONTROL_TIMEOUT_MS,
  controlReplyPath,
  controlRequestPath,
  runtimeIsLive,
  runtimeMarkerPath,
  tailnetUrlFor,
  TailscaleRuntime,
  writeControlRequest,
  type RuntimeOptions,
  type TailscaleSettings,
  NODE_ID,
  NODE_TYPE,
  nodeDataOf,
  statusMarkdown,
  tailnetLoginItem,
} from "../../../src/connection/tailnet/index.ts";
import { cleanupTempRoots } from "../../support.ts";
import { FakeBinding, testStore, type FakeNode } from "./support.ts";

const roots: string[] = [];
const servers: (() => Promise<void> | void)[] = [];
afterAll(async () => {
  for (const stop of servers.splice(0)) await stop();
  await cleanupTempRoots();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "tailscale-test-"));
  roots.push(root);
  return root;
}

function settings(overrides: Partial<TailscaleSettings> = {}): TailscaleSettings {
  return {
    enabled: true,
    hostname: "operad-test",
    controlUrl: undefined,
    allowUsers: [],
    ...overrides,
  };
}

/** Writes tailnet.json the way a person editing the home settings would. */
function writeTailscaleConfig(home: string, values: Partial<TailscaleSettings>): void {
  writeFileSync(join(home, "tailnet.json"), `${JSON.stringify(values)}\n`);
}

/** Reads an open file from its start, as another process holding it open would. */
function readAt(handle: number): string {
  const buffer = Buffer.alloc(4096);
  const read = readSync(handle, buffer, 0, buffer.length, 0);
  return buffer.subarray(0, read).toString("utf8");
}

interface Rig {
  readonly home: string;
  readonly runtime: TailscaleRuntime;
  readonly binding: FakeBinding;
  readonly store: Store;
  readonly logs: string[];
  readonly node: FakeNode;
}

function rig(
  options: {
    readonly binding?: FakeBinding | undefined;
    readonly values?: Partial<TailscaleSettings> | undefined;
    readonly target?: RuntimeOptions["target"] | undefined;
    readonly authKey?: string | undefined;
    readonly store?: Store | undefined;
    readonly beforeMarkerRename?: RuntimeOptions["beforeMarkerRename"] | undefined;
    readonly clock?: (() => number) | undefined;
    readonly beforeStart?: ((home: string) => void) | undefined;
  } = {},
): { readonly rig: Rig; readonly started: Promise<void> } {
  const home = scratch();
  const binding = options.binding ?? new FakeBinding();
  const store = options.store ?? testStore();
  const logs: string[] = [];
  const runtime = new TailscaleRuntime(
    {
      home,
      store,
      logger: {
        write: async (text) => {
          logs.push(text);
          return text;
        },
      },
      binding,
      clock: options.clock ?? (() => 1_000),
      target: options.target ?? (async () => ({ target: { host: "127.0.0.1", port: 8765 } })),
      readAuthKey: async () => options.authKey,
      onLog: (line) => logs.push(line),
      ...(options.beforeMarkerRename === undefined
        ? {}
        : { beforeMarkerRename: options.beforeMarkerRename }),
    },
    settings(options.values),
  );
  if (options.beforeStart !== undefined) options.beforeStart(home);
  return {
    rig: { home, runtime, binding, store, logs, node: binding.node },
    started: runtime.start(),
  };
}

test("an enabled node publishes its status and points Tailscale at the loopback proxy", async () => {
  const { rig: r, started } = rig();
  await started;
  expect(r.binding.options[0]?.stateDir).toBe(join(r.home, "tailnet"));
  expect(r.binding.options[0]?.logPath).toBe(join(r.home, "tailnet", "tailscale.log"));
  expect(r.binding.options[0]?.hostname).toBe("operad-test");
  const stored = r.store.get(NODE_TYPE, NODE_ID);
  const data = nodeDataOf(stored?.data);
  expect(data).toMatchObject({
    state: "running",
    enabled: true,
    tailnetName: "example.ts.net",
    selfName: "operad-test.example.ts.net",
    selfAddress: "100.64.0.7",
    url: "http://operad-test.example.ts.net",
  });
  expect(statusMarkdown(data)).toContain("- URL: http://operad-test.example.ts.net");
  expect(statusMarkdown(data)).toContain(
    "- HTTPS: off in this tailnet; turn on HTTPS certificates in the Tailscale admin console under DNS for an https address",
  );
  const proxy = r.runtime.proxyUrl();
  expect(proxy).toStartWith("http://127.0.0.1:");
  expect(r.node.serveConfigs.at(-1)).toEqual({
    TCP: { "80": { HTTP: true } },
    Web: {
      "operad-test.example.ts.net:80": { Handlers: { "/": { Proxy: proxy } } },
    },
  });
  expect(runtimeIsLive(r.home)).toBe(true);
  await r.runtime.stop();
  expect(r.node.closeCount).toBe(1);
  expect(r.node.serveConfigs.at(-1)).toEqual({});
  expect(runtimeIsLive(r.home)).toBe(false);
  expect(nodeDataOf((r.store.get(NODE_TYPE, NODE_ID))?.data).state).toBe("stopped");
});

test("HTTPS certificates make the node serve :443 and show an https URL", async () => {
  const { rig: r, started } = rig({ binding: new FakeBinding() });
  r.node.currentStatus = {
    ...r.node.currentStatus,
    certDomains: ["operad-test.example.ts.net"],
  };
  await started;
  const data = nodeDataOf((r.store.get(NODE_TYPE, NODE_ID))?.data);
  expect(data.url).toBe("https://operad-test.example.ts.net");
  expect(statusMarkdown(data)).not.toContain("- HTTPS:");
  expect(r.node.serveConfigs.at(-1)).toEqual({
    TCP: { "443": { HTTPS: true } },
    Web: {
      "operad-test.example.ts.net:443": {
        Handlers: { "/": { Proxy: r.runtime.proxyUrl() } },
      },
    },
  });
  await r.runtime.stop();
});

test("a failed serve config is tried again on a later tick", async () => {
  const { rig: r, started } = rig();
  r.node.serveFailures = 1;
  await started;
  expect(r.node.serveConfigs).toEqual([]);
  expect(r.logs.join("\n")).toContain("could not set the node's serve config");
  await r.runtime.sync(settings());
  expect(r.node.serveConfigs.at(-1)).toMatchObject({
    TCP: { "80": { HTTP: true } },
    Web: { "operad-test.example.ts.net:80": { Handlers: { "/": { Proxy: r.runtime.proxyUrl() } } } },
  });
  await r.runtime.stop();
});

test("the running node offers its tailnet URL to pair, and the stopped one offers none", async () => {
  const { rig: r, started } = rig({ binding: new FakeBinding() });
  r.node.currentStatus = {
    ...r.node.currentStatus,
    certDomains: ["operad-test.example.ts.net"],
  };
  await started;
  expect(tailnetUrlFor(r.home)).toBe("https://operad-test.example.ts.net");
  await r.runtime.sync(settings({ enabled: false }));
  expect(tailnetUrlFor(r.home)).toBeUndefined();
  await r.runtime.stop();
  expect(tailnetUrlFor(r.home)).toBeUndefined();
  expect(runtimeIsLive(r.home)).toBe(false);
});

test("the auth key and control server reach the node and the key is never logged", async () => {
  const key = "tskey-secret-do-not-log";
  const { rig: r, started } = rig({
    values: { controlUrl: "https://headscale.example" },
    authKey: key,
  });
  await started;
  expect(r.binding.options[0]?.authKey).toBe(key);
  expect(r.binding.options[0]?.controlUrl).toBe("https://headscale.example");
  expect(r.logs.join("\n")).not.toContain(key);
  await r.runtime.stop();
});

test("only the owner, listed users and listed tags pass the proxy", async () => {
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("served"),
  });
  servers.push(() => upstream.stop(true));
  const { rig: r, started } = rig({
    values: { allowUsers: ["other@example.com", "8", "tag:ci"] },
    target: async () => ({ target: { host: "127.0.0.1", port: upstream.port ?? 0 } }),
  });
  r.node.whoisAnswers.set("100.64.0.2", { tags: ["tag:ci"], userId: 123 });
  r.node.whoisAnswers.set("100.64.0.4", { userId: 8, loginName: "id-user@example.com" });
  r.node.whoisAnswers.set("100.64.0.3", { tags: ["tag:other"], userId: 124 });
  r.node.whoisAnswers.set("100.64.0.5", { userId: 7, loginName: "owner@example.com" });
  r.node.whoisAnswers.set("100.64.0.6", { userId: 99, loginName: "other@example.com" });
  r.node.whoisAnswers.set("100.64.0.9", { userId: 100, loginName: "stranger@example.com" });
  await started;
  const proxy = r.runtime.proxyUrl();
  if (proxy === undefined) throw new Error("the proxy started");

  const owner = await fetch(proxy, {
    headers: { "tailscale-user-login": "owner@example.com", "x-forwarded-for": "100.64.0.5" },
  });
  expect(owner.status).toBe(200);
  const other = await fetch(proxy, {
    headers: { "tailscale-user-login": "other@example.com", "x-forwarded-for": "100.64.0.6" },
  });
  expect(other.status).toBe(200);
  const stranger = await fetch(proxy, {
    headers: { "tailscale-user-login": "stranger@example.com", "x-forwarded-for": "100.64.0.9" },
  });
  expect(stranger.status).toBe(403);
  const byId = await fetch(proxy, {
    headers: {
      "tailscale-user-login": "id-user@example.com",
      "x-forwarded-for": "100.64.0.4",
    },
  });
  expect(byId.status).toBe(200);
  // The owner's own tagged device carries no login, so whois names its user id.
  const ownerDevice = await fetch(proxy, { headers: { "x-forwarded-for": "100.64.0.5" } });
  expect(ownerDevice.status).toBe(200);

  const tagged = await fetch(proxy, { headers: { "x-forwarded-for": "100.64.0.2" } });
  expect(tagged.status).toBe(200);
  const otherTag = await fetch(proxy, { headers: { "x-forwarded-for": "100.64.0.3" } });
  expect(otherTag.status).toBe(403);
  // A local request cannot pass by forging the login header or the leading address.
  const forgedLogin = await fetch(proxy, {
    headers: { "tailscale-user-login": "owner@example.com" },
  });
  expect(forgedLogin.status).toBe(403);
  const forgedAddress = await fetch(proxy, {
    headers: {
      "tailscale-user-login": "owner@example.com",
      "x-forwarded-for": "100.64.0.5, 100.64.0.3",
    },
  });
  expect(forgedAddress.status).toBe(403);
  const controlLogin = await fetch(proxy, {
    headers: { "tailscale-user-login": "=?utf-8?q?bad=07login@example.com?=" },
  });
  expect(controlLogin.status).toBe(403);
  const newlineLogin = await fetch(proxy, {
    headers: { "tailscale-user-login": "=?utf-8?q?line=0A=E2=80=A8=E2=80=AEbreak@example.com?=" },
  });
  expect(newlineLogin.status).toBe(403);
  const logText = r.logs.join("\n");
  expect(logText).toContain("refused a connection from stranger@example.com");
  expect(logText).toContain("refused a connection from tag:other");
  expect(logText).toContain("refused a connection from badlogin@example.com with no tailnet address");
  expect(logText).toContain("refused a connection from linebreak@example.com with no tailnet address");
  expect(logText).not.toContain("\u0007");
  expect(logText).not.toContain("\u2028");
  expect(logText).not.toContain("\u202e");
  await r.runtime.stop();
});

test("a missing library logs how to build it once and stays off until settings change", async () => {
  const home = scratch();
  const store = testStore();
  const logs: string[] = [];
  let attempts = 0;
  const runtime = new TailscaleRuntime(
    {
      home,
      store,
      logger: { write: async (text) => (logs.push(text), text) },
      binding: {
        async openNode() {
          attempts += 1;
          throw new Error("the tailscale library is not built; run `bash scripts/build-libtailscale.sh`");
        },
      },
      target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
      readAuthKey: async () => undefined,
      onLog: (line) => logs.push(line),
    },
    settings(),
  );
  await runtime.start();
  const data = nodeDataOf((store.get(NODE_TYPE, NODE_ID))?.data);
  expect(data.state).toBe("stopped");
  expect(data.note).toContain("build-libtailscale.sh");
  expect(attempts).toBe(1);
  expect(
    new Set(logs.filter((line) => line.includes("build-libtailscale.sh")).map((line) => line.trim())).size,
  ).toBe(1);
  await runtime.sync(settings());
  await runtime.sync(settings());
  expect(attempts).toBe(1);
});

test("an unchanged status writes no new node version", async () => {
  const base = testStore();
  let puts = 0;
  const storePut = base.put.bind(base);
  base.put = (...args: Parameters<typeof base.put>) => {
    puts += 1;
    return storePut(...args);
  };
  const { rig: r, started } = rig({ store: base });
  await started;
  await r.runtime.sync(settings());
  const before = puts;
  await r.runtime.sync(settings());
  await r.runtime.sync(settings());
  expect(puts).toBe(before);
  await r.runtime.stop();
});

test("a changed hostname restarts the node with the new name", async () => {
  const { rig: r, started } = rig();
  await started;
  r.node.currentStatus = {
    ...r.node.currentStatus,
    selfDnsName: "operad-new.example.ts.net",
    selfName: "operad-new",
  };
  await r.runtime.sync(settings({ hostname: "operad-new" }));
  expect(r.node.closeCount).toBe(1);
  expect(r.binding.options[1]?.hostname).toBe("operad-new");
  expect(nodeDataOf((r.store.get(NODE_TYPE, NODE_ID))?.data).selfName).toBe("operad-new.example.ts.net");
  expect(r.node.serveConfigs.at(-1)).toMatchObject({
    Web: { "operad-new.example.ts.net:80": { Handlers: { "/": { Proxy: r.runtime.proxyUrl() } } } },
  });
  await r.runtime.stop();
});

test("turning the setting off clears the config and closes the node", async () => {
  const { rig: r, started } = rig();
  await started;
  await r.runtime.sync(settings({ enabled: false }));
  expect(r.node.closeCount).toBe(1);
  expect(nodeDataOf((r.store.get(NODE_TYPE, NODE_ID))?.data).enabled).toBe(false);
  await r.runtime.sync(settings({ enabled: true }));
  expect(nodeDataOf((r.store.get(NODE_TYPE, NODE_ID))?.data).state).toBe("running");
  expect(r.node.serveConfigs.filter((config) => Object.keys(config).length > 0).length).toBe(2);
  await r.runtime.stop();
  expect(r.node.closeCount).toBe(2);
});

test("a source at start with the node off leaves no state directory", async () => {
  const { rig: r, started } = rig({ values: { enabled: false } });
  await started;
  expect(runtimeIsLive(r.home)).toBe(true);
  expect(existsSync(runtimeMarkerPath(r.home))).toBe(true);
  expect(existsSync(join(r.home, "tailnet"))).toBe(false);
  await r.runtime.stop();
  expect(runtimeIsLive(r.home)).toBe(false);
});

test("a failed start is tried again only when a person asks", async () => {
  const nodes = new FakeBinding();
  let attempts = 0;
  const binding: TailscaleBinding = {
    async openNode(options) {
      attempts += 1;
      if (attempts === 1) throw new Error("the node is not ready");
      return await nodes.openNode(options);
    },
  };
  const home = scratch();
  const runtime = new TailscaleRuntime(
    {
      home,
      store: testStore(),
      logger: { write: async (text) => text },
      binding,
      clock: () => 1_000,
      target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
      readAuthKey: async () => undefined,
    },
    settings(),
  );
  await runtime.start();
  expect(runtime.data().state).toBe("stopped");
  await runtime.sync(settings());
  expect(attempts).toBe(1);
  await runtime.sync(settings(), { retry: true });
  expect(attempts).toBe(2);
  expect(runtime.data().state).toBe("running");
  await runtime.stop();
});

test("a login publishes the link, an inbox item and the login line", async () => {
  const binding = new FakeBinding();
  binding.node.currentStatus = {
    backend: "NeedsLogin",
    authUrl: "https://login.example.test/a",
    tailnetName: "example.ts.net",
    dnsSuffix: "example.ts.net",
    selfName: "operad-test",
    selfDnsName: "operad-test.example.ts.net",
    selfAddresses: ["100.64.0.7"],
    selfUserId: 7,
  };
  const { rig: r, started } = rig({ binding });
  await started;
  const data = nodeDataOf((r.store.get(NODE_TYPE, NODE_ID))?.data);
  expect(data.state).toBe("needs login");
  expect(data.authUrl).toBe("https://login.example.test/a");
  expect(statusMarkdown(data)).not.toContain("- Login:");
  expect(statusMarkdown(data)).not.toContain("https://login.example.test/a");

  const item = tailnetLoginItem(r.store);
  expect(item).toMatchObject({
    prompt: "Open this link to log in to Tailscale: https://login.example.test/a",
    url: "https://login.example.test/a",
  });
  expect(await r.runtime.login()).toBe("Log in to Tailscale: https://login.example.test/a");
  expect(await r.runtime.logout()).toBe("Tailscale forgot this node.");
  expect(r.node.logoutCount).toBe(1);
  expect(r.node.closeCount).toBe(1);
  // The source is still here; only the node's state went.
  expect(runtimeIsLive(r.home)).toBe(true);
  expect(nodeDataOf((r.store.get(NODE_TYPE, NODE_ID))?.data)).toMatchObject({
    state: "stopped",
    enabled: false,
  });
  await r.runtime.sync(settings({ enabled: true }));
  expect(r.node.closeCount).toBe(1);
  expect(runtimeIsLive(r.home)).toBe(true);
  await r.runtime.stop();
});

test("a logout request left by another process reaches the running source", async () => {
  const { rig: r, started } = rig();
  await started;
  writeControlRequest(r.home, "logout");
  await r.runtime.sync(settings({ enabled: false }));
  expect(r.node.logoutCount).toBe(1);
  expect(r.node.closeCount).toBe(1);
  expect(nodeDataOf((r.store.get(NODE_TYPE, NODE_ID))?.data).state).toBe("stopped");
});

test("turning the node on by its setting cancels a pending logout", async () => {
  const { rig: r, started } = rig({ values: { enabled: false } });
  await started;
  writeControlRequest(r.home, "logout");
  // The person edited the setting in config.json, and the tick read it.
  writeTailscaleConfig(r.home, { enabled: true });
  await r.runtime.sync(
    settings({ enabled: true, hostname: "operad-new", allowUsers: ["other@example.com"] }),
  );
  expect(existsSync(controlRequestPath(r.home))).toBe(false);
  expect(r.node.logoutCount).toBe(0);
  expect(r.binding.options[0]?.hostname).toBe("operad-new");
  expect(nodeDataOf((r.store.get(NODE_TYPE, NODE_ID))?.data).state).toBe("running");
  await r.runtime.stop();
});

test("a failed logout keeps the node and leaves a request for a later pass", async () => {
  const { rig: r, started } = rig();
  await started;
  mkdirSync(join(r.home, "tailnet"), { recursive: true });
  writeFileSync(join(r.home, "tailnet", "tailscaled.state"), "node");
  r.node.logoutFailures = 1;
  await expect(r.runtime.logout()).rejects.toThrow("state was kept");
  expect(r.node.closeCount).toBe(0);
  expect(nodeDataOf((r.store.get(NODE_TYPE, NODE_ID))?.data).state).toBe("running");
  expect(existsSync(controlRequestPath(r.home))).toBe(true);
  expect(existsSync(join(r.home, "tailnet", "tailscaled.state"))).toBe(true);
  await r.runtime.sync(settings({ enabled: false }));
  expect(r.node.logoutCount).toBe(2);
  expect(existsSync(controlRequestPath(r.home))).toBe(false);
  expect(nodeDataOf((r.store.get(NODE_TYPE, NODE_ID))?.data).state).toBe("stopped");
  await r.runtime.stop();
});

test("a logout that keeps failing waits longer before each new try", async () => {
  const now = { value: 1_000 };
  const { rig: r, started } = rig({ clock: () => now.value });
  await started;
  mkdirSync(join(r.home, "tailnet"), { recursive: true });
  writeFileSync(join(r.home, "tailnet", "tailscaled.state"), "node");
  r.node.logoutFailures = 5;
  const refusals = () =>
    r.logs.filter((line) => line.startsWith("tailscale: could not log the node out:") && !line.endsWith("\n"))
      .length;
  writeControlRequest(r.home, "logout");
  await r.runtime.sync(settings({ enabled: false }));
  expect(r.node.logoutCount).toBe(1);
  expect(refusals()).toBe(1);
  // The next tick is a second later, after the first wait of one second.
  now.value += 1_000;
  await r.runtime.sync(settings({ enabled: false }));
  expect(r.node.logoutCount).toBe(2);
  expect(refusals()).toBe(2);
  // The third tick falls inside the two seconds the second failure waits for.
  now.value += 1_000;
  await r.runtime.sync(settings({ enabled: false }));
  expect(r.node.logoutCount).toBe(2);
  expect(refusals()).toBe(2);
  expect(existsSync(controlRequestPath(r.home))).toBe(true);
  // That wait ends, so the pass tries again.
  now.value += 1_000;
  await r.runtime.sync(settings({ enabled: false }));
  expect(r.node.logoutCount).toBe(3);
  r.node.logoutFailures = 0;
  now.value += 4_000;
  await r.runtime.sync(settings({ enabled: false }));
  expect(r.node.logoutCount).toBe(4);
  expect(existsSync(controlRequestPath(r.home))).toBe(false);
  await r.runtime.stop();
});

test("an answer that no action waited for is removed after the wait", async () => {
  const now = { value: 1_000 };
  const { rig: r, started } = rig({ clock: () => now.value });
  await started;
  mkdirSync(join(r.home, "tailnet"), { recursive: true });
  writeFileSync(join(r.home, "tailnet", "tailscaled.state"), "node");
  writeControlRequest(r.home, "logout");
  await r.runtime.sync(settings({ enabled: false }));
  expect(existsSync(controlRequestPath(r.home))).toBe(false);
  // The action that asked is gone; its answer waits for nothing now.
  expect(existsSync(controlReplyPath(r.home))).toBe(true);
  now.value += CONTROL_TIMEOUT_MS - 1_000;
  await r.runtime.sync(settings({ enabled: false }));
  expect(existsSync(controlReplyPath(r.home))).toBe(true);
  now.value += 1_000;
  await r.runtime.sync(settings({ enabled: false }));
  expect(existsSync(controlReplyPath(r.home))).toBe(false);
  await r.runtime.stop();
});

test("a pending logout is cancelled while the setting stays on", async () => {
  const { rig: r, started } = rig();
  // The source started with the setting on, so no edit turns it on later.
  await started;
  writeTailscaleConfig(r.home, { enabled: true });
  writeControlRequest(r.home, "logout");
  await r.runtime.sync(settings({ enabled: true }));
  expect(existsSync(controlRequestPath(r.home))).toBe(false);
  expect(r.node.logoutCount).toBe(0);
  await r.runtime.stop();
});

test("a source that starts with the node on cancels a leftover logout request", async () => {
  const { rig: r, started } = rig({
    beforeStart: (home) => {
      writeTailscaleConfig(home, { enabled: true });
      // A request an earlier source left for a pass that never came.
      writeControlRequest(home, "logout");
    },
  });
  await started;
  expect(existsSync(controlRequestPath(r.home))).toBe(false);
  expect(r.node.logoutCount).toBe(0);
  expect(nodeDataOf((r.store.get(NODE_TYPE, NODE_ID))?.data).state).toBe("running");
  await r.runtime.stop();
});

test("a new logout request is not held back by the earlier wait", async () => {
  const now = { value: 1_000 };
  const { rig: r, started } = rig({ clock: () => now.value });
  await started;
  mkdirSync(join(r.home, "tailnet"), { recursive: true });
  writeFileSync(join(r.home, "tailnet", "tailscaled.state"), "node");
  r.node.logoutFailures = 2;
  writeControlRequest(r.home, "logout");
  await r.runtime.sync(settings({ enabled: false }));
  expect(r.node.logoutCount).toBe(1);
  now.value += 1_000;
  await r.runtime.sync(settings({ enabled: false }));
  expect(r.node.logoutCount).toBe(2);
  // The second failure waits two seconds, but a person asks again now.
  writeControlRequest(r.home, "logout");
  await r.runtime.sync(settings({ enabled: false }));
  expect(r.node.logoutCount).toBe(3);
  expect(existsSync(controlRequestPath(r.home))).toBe(false);
  expect(existsSync(controlReplyPath(r.home))).toBe(true);
  await r.runtime.stop();
});

test("a person's off retries a logout the earlier wait held back", async () => {
  const now = { value: 1_000 };
  const { rig: r, started } = rig({ clock: () => now.value });
  await started;
  mkdirSync(join(r.home, "tailnet"), { recursive: true });
  writeFileSync(join(r.home, "tailnet", "tailscaled.state"), "node");
  r.node.logoutFailures = 1;
  writeControlRequest(r.home, "logout");
  await r.runtime.sync(settings({ enabled: false }));
  expect(r.node.logoutCount).toBe(1);
  // The `off` action asks again in the same tick, and is not held back by the
  // second the failure waits for.
  await r.runtime.sync(settings({ enabled: false }), { retry: true });
  expect(r.node.logoutCount).toBe(2);
  expect(existsSync(controlRequestPath(r.home))).toBe(false);
  await r.runtime.stop();
});

test("a control file is replaced whole, so a reader keeps the old one", async () => {
  const now = { value: 1_000 };
  const { rig: r, started } = rig({ clock: () => now.value });
  await started;
  mkdirSync(join(r.home, "tailnet"), { recursive: true });
  writeFileSync(join(r.home, "tailnet", "tailscaled.state"), "node");
  r.node.logoutFailures = 2;
  writeControlRequest(r.home, "logout");
  // A second ask replaces the request, and a reader holding the old file open
  // still reads the old one whole.
  const request = openSync(controlRequestPath(r.home), "r");
  const asked = readAt(request);
  writeControlRequest(r.home, "logout");
  expect(readAt(request)).toBe(asked);
  closeSync(request);
  // The answer is replaced the same way when a later try answers again.
  await r.runtime.sync(settings({ enabled: false }));
  const reply = openSync(controlReplyPath(r.home), "r");
  const answered = readAt(reply);
  now.value += 1_000;
  await r.runtime.sync(settings({ enabled: false }));
  expect(readAt(reply)).toBe(answered);
  expect(readAt(reply)).not.toBe("");
  closeSync(reply);
  await r.runtime.stop();
});

test("settings that still say on do not cancel a logout request", async () => {
  const { rig: r, started } = rig();
  await started;
  // The logout wrote `enabled: false` into config.json ...
  writeTailscaleConfig(r.home, { enabled: false });
  writeControlRequest(r.home, "logout");
  // ... and these settings were read before it did, so they are not a person
  // turning the node back on.
  await r.runtime.sync(settings({ enabled: true }));
  expect(existsSync(controlRequestPath(r.home))).toBe(true);
  expect(r.node.logoutCount).toBe(0);
  expect(nodeDataOf((r.store.get(NODE_TYPE, NODE_ID))?.data).state).toBe("running");
  await r.runtime.stop();
});

test("the node object starts stopped when the node is off", async () => {
  const home = scratch();
  const store = testStore();
  const runtime = new TailscaleRuntime(
    {
      home,
      store,
      logger: { write: async (text) => text },
      binding: new FakeBinding(),
      clock: () => 1_000,
      target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
      readAuthKey: async () => undefined,
    },
    settings({ enabled: false, hostname: "operad-mac-mini" }),
  );
  await runtime.start();
  const data = nodeDataOf((store.get(NODE_TYPE, NODE_ID))?.data);
  expect(data).toMatchObject({
    state: "stopped",
    enabled: false,
    hostname: "operad-mac-mini",
  });
  await runtime.stop();
});

test("a source that starts keeps the node identity an earlier one stored", async () => {
  const store = testStore();
  store.put(
    NODE_TYPE,
    NODE_ID,
    {
      state: "stopped",
      enabled: false,
      hostname: "operad-test",
      selfName: "operad-test.example.ts.net",
      selfAddress: "100.64.0.7",
      selfLogin: "owner@example.com",
    },
    "test",
  );
  const { rig: r, started } = rig({ store, values: { enabled: false } });
  await started;
  expect(nodeDataOf((store.get(NODE_TYPE, NODE_ID))?.data)).toMatchObject({
    state: "stopped",
    selfName: "operad-test.example.ts.net",
    selfAddress: "100.64.0.7",
    selfLogin: "owner@example.com",
  });
  await r.runtime.stop();
});

test("an unchanged sync leaves the running marker and its state directory alone", async () => {
  const { rig: r, started } = rig();
  await started;
  const marker = runtimeMarkerPath(r.home);
  utimesSync(marker, new Date(1_000_000), new Date(1_000_000));
  const before = statSync(marker).mtimeMs;
  await r.runtime.sync(settings());
  expect(statSync(marker).mtimeMs).toBe(before);
  await r.runtime.stop();
});

test("a syncSoon tick does not wait on the node's LocalAPI", async () => {
  const binding = new FakeBinding();
  const node = binding.node;
  const status = node.status.bind(node);
  let entered: (() => void) | undefined;
  const enteredStatus = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  node.status = async () => {
    entered?.();
    await gate;
    return await status();
  };
  const home = scratch();
  const store = testStore();
  const runtime = new TailscaleRuntime(
    {
      home,
      store,
      logger: { write: async (text) => text },
      binding,
      clock: () => 1_000,
      target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
      readAuthKey: async () => undefined,
    },
    settings({ enabled: false }),
  );
  await runtime.start();
  const run = runtime.syncSoon(Promise.resolve(settings({ enabled: true })));
  await enteredStatus;
  expect(nodeDataOf(store.get(NODE_TYPE, NODE_ID)?.data).state).toBe("stopped");
  release?.();
  await run;
  expect(nodeDataOf(store.get(NODE_TYPE, NODE_ID)?.data).state).toBe("running");
  await runtime.stop();
});

test("a failed start leaves the node stopped and names the reason", async () => {
  const home = scratch();
  const store = testStore();
  const logs: string[] = [];
  const binding: TailscaleBinding = {
    async openNode() {
      throw new Error("the tailscale library is not installed");
    },
  };
  const runtime = new TailscaleRuntime(
    {
      home,
      store,
      logger: { write: async (text) => (logs.push(text), text) },
      binding,
      clock: () => 1_000,
      target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
      readAuthKey: async () => undefined,
    },
    settings(),
  );
  await runtime.start();
  const data = nodeDataOf(store.get(NODE_TYPE, NODE_ID)?.data);
  expect(data.state).toBe("stopped");
  expect(data.note).toContain("tailscale library is not installed");
  expect(logs.join("\n")).toContain("the node did not start");
  await runtime.stop();
});

test("logout of a node that is off logs it out before removing its state", async () => {
  const binding = new FakeBinding();
  const { rig: r, started } = rig({ binding, values: { enabled: false } });
  await started;
  mkdirSync(join(r.home, "tailnet"), { recursive: true });
  writeFileSync(join(r.home, "tailnet", "tailscaled.state"), "node");
  expect(await r.runtime.logout()).toBe("Tailscale forgot this node.");
  expect(binding.node.logoutCount).toBe(1);
  expect(binding.node.closeCount).toBe(1);
  expect(existsSync(join(r.home, "tailnet"))).toBe(false);
  await r.runtime.stop();
});

test("a logout the control server refuses keeps the state", async () => {
  const binding = new FakeBinding();
  binding.node.logout = async () => {
    throw new Error("the control server is unreachable");
  };
  const { rig: r, started } = rig({ binding });
  await started;
  mkdirSync(join(r.home, "tailnet"), { recursive: true });
  writeFileSync(join(r.home, "tailnet", "tailscaled.state"), "node");
  await expect(r.runtime.logout()).rejects.toThrow(
    "Tailscale could not log this device out of the control server, so its state was kept",
  );
  expect(existsSync(join(r.home, "tailnet", "tailscaled.state"))).toBe(true);
  await r.runtime.stop();
});

test("a logout of a stored node that cannot open keeps the state", async () => {
  const binding: TailscaleBinding = {
    async openNode() {
      throw new Error("the control server is unreachable");
    },
  };
  const home = scratch();
  const runtime = new TailscaleRuntime(
    {
      home,
      store: testStore(),
      logger: { write: async (text) => text },
      binding,
      clock: () => 1_000,
      target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
      readAuthKey: async () => undefined,
    },
    settings({ enabled: false }),
  );
  await runtime.start();
  mkdirSync(join(home, "tailnet"), { recursive: true });
  writeFileSync(join(home, "tailnet", "tailscaled.state"), "node");
  await expect(runtime.logout()).rejects.toThrow("state was kept");
  expect(existsSync(join(home, "tailnet", "tailscaled.state"))).toBe(true);
  await runtime.stop();
});

test("ticks that arrive during a slow sync coalesce into one more", async () => {
  const { rig: r, started } = rig({ values: { enabled: false } });
  await started;
  const node = r.node;
  const status = node.status.bind(node);
  let entered: (() => void) | undefined;
  const enteredStatus = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  node.status = async () => {
    entered?.();
    await gate;
    return await status();
  };
  const first = r.runtime.syncSoon(Promise.resolve(settings()));
  await enteredStatus;
  const later = Array.from({ length: 4 }, () =>
    r.runtime.syncSoon(Promise.resolve(settings())),
  );
  release?.();
  await Promise.all([first, ...later]);
  expect(r.node.statuses).toHaveLength(2);
  await r.runtime.stop();
});

test("the running marker is renamed into place after a complete write", async () => {
  const writes: { temporary: string; file: string; text: string }[] = [];
  const { rig: r, started } = rig({
    beforeMarkerRename: (temporary, file) => {
      writes.push({ temporary, file, text: readFileSync(temporary, "utf8") });
    },
  });
  await started;
  expect(writes.length).toBeGreaterThan(0);
  for (const write of writes) {
    expect(write.file).toBe(runtimeMarkerPath(r.home));
    expect(write.temporary).not.toBe(write.file);
    expect(JSON.parse(write.text)).toMatchObject({ pid: process.pid });
  }
  await r.runtime.stop();
});
