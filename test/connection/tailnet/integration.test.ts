import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createClientToken,
  openStore,
  startTailnet,
  type TailscaleSettings,
} from "../../../src/index.ts";
import { startServe } from "../../../src/cli/serve.ts";
import { cleanupTempRoots, tempRoot } from "../../support.ts";
import { httpFixture } from "../http-support.ts";
import { FakeBinding } from "./support.ts";

afterAll(cleanupTempRoots);

function enabledSettings(overrides: Partial<TailscaleSettings> = {}): TailscaleSettings {
  return {
    enabled: true,
    hostname: "operad-test",
    controlUrl: undefined,
    allowUsers: [],
    ...overrides,
  };
}

async function withTailnet(
  options: { readonly binding?: FakeBinding | undefined; readonly settings?: TailscaleSettings | undefined } = {},
) {
  const f = await httpFixture();
  const binding = options.binding ?? new FakeBinding();
  binding.node.whoisAnswers.set("100.64.0.7", { userId: 7, loginName: "owner@example.com" });
  binding.node.whoisAnswers.set("100.64.0.9", { userId: 99, loginName: "stranger@example.com" });
  const port = Number(new URL(f.server.origin).port);
  const tailnet = await startTailnet({
    home: f.root,
    store: f.store,
    settings: options.settings ?? enabledSettings(),
    logger: { write: async (text) => (f.logged.push(text), text) },
    binding,
    clock: () => 1_000,
    target: async () => ({ target: { host: "127.0.0.1", port } }),
  });
  const proxy = tailnet.runtime.proxyUrl();
  if (proxy === undefined) throw new Error("the fake node started its proxy");
  return {
    f,
    binding,
    tailnet,
    proxy,
    async stop() {
      await tailnet.stop();
      await f.stop();
    },
  };
}

describe("the tailnet node", () => {
  test("a login link from the fake library reaches the HTTP inbox and not a project session's list_inbox", async () => {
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
    const t = await withTailnet({ binding });
    try {
      const expected = {
        prompt: "Open this link to log in to Tailscale: https://login.example.test/a",
        url: "https://login.example.test/a",
      };
      expect((await t.f.api.readInbox()).items).toContainEqual({ kind: "login", ...expected });
      const response = await fetch(t.f.server.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${t.f.session}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_inbox", arguments: {} },
        }),
      });
      const answer = (await response.json()) as {
        result?: { structuredContent?: { inbox: Record<string, unknown>[] } };
      };
      const inbox = answer.result?.structuredContent?.inbox ?? [];
      expect(inbox.some((item) => item.kind === "login")).toBe(false);
      expect(JSON.stringify(answer)).not.toContain("login.example.test");
    } finally {
      await t.stop();
    }
  });

  test("the owner reaches the HTTP interface and MCP; a non-owner and a request without a token are refused", async () => {
    const t = await withTailnet();
    try {
      const owner = {
        "tailscale-user-login": "owner@example.com",
        "x-forwarded-for": "100.64.0.7",
      };
      const inbox = await fetch(`${t.proxy}/v1/inbox`, {
        headers: {
          ...owner,
          authorization: `Bearer ${t.f.token}`,
        },
      });
      expect(inbox.status).toBe(200);
      expect(await inbox.json()).toEqual({ items: [] });

      const mcp = await fetch(`${t.proxy}/mcp`, {
        method: "POST",
        headers: {
          ...owner,
          authorization: `Bearer ${t.f.session}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(mcp.status).toBe(200);

      const stranger = await fetch(`${t.proxy}/v1/inbox`, {
        headers: {
          "tailscale-user-login": "stranger@example.com",
          "x-forwarded-for": "100.64.0.9",
          authorization: `Bearer ${t.f.token}`,
        },
      });
      expect(stranger.status).toBe(403);

      const noToken = await fetch(`${t.proxy}/v1/inbox`, {
        headers: owner,
      });
      expect(noToken.status).toBe(401);
      const mcpNoToken = await fetch(`${t.proxy}/mcp`, {
        method: "POST",
        headers: {
          ...owner,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(mcpNoToken.status).toBe(401);
    } finally {
      await t.stop();
    }
  });

  test("a local process can name a listed tailnet address in one X-Forwarded-For and pass whois, but still needs a token", async () => {
    const t = await withTailnet();
    try {
      const forged = { "x-forwarded-for": "100.64.0.7" };
      const withToken = await fetch(`${t.proxy}/v1/inbox`, {
        headers: { ...forged, authorization: `Bearer ${t.f.token}` },
      });
      expect(withToken.status).toBe(200);
      const withoutToken = await fetch(`${t.proxy}/v1/inbox`, { headers: forged });
      expect(withoutToken.status).toBe(401);
    } finally {
      await t.stop();
    }
  });

  test("serve turns the node on from tailnet.json, serves through it, and keeps it off when missing", async () => {
    const offRoot = await tempRoot();
    const offBinding = new FakeBinding();
    const off = await startServe({
      home: offRoot,
      port: 0,
      log: () => undefined,
      tailnet: { binding: offBinding, machine: "mac-mini" },
    });
    try {
      expect(offBinding.options).toHaveLength(0);
    } finally {
      await off.stop();
    }

    const root = await tempRoot();
    const store = openStore({ path: join(root, "store.sqlite") });
    const { token } = createClientToken(store, { client: "desktop" });
    store.close();
    writeFileSync(
      join(root, "tailnet.json"),
      JSON.stringify({ enabled: true, hostname: "operad-serve" }),
    );
    const binding = new FakeBinding();
    binding.node.currentStatus = {
      ...binding.node.currentStatus,
      selfName: "operad-serve",
      selfDnsName: "operad-serve.example.ts.net",
    };
    binding.node.whoisAnswers.set("100.64.0.7", { userId: 7, loginName: "owner@example.com" });
    const serve = await startServe({
      home: root,
      port: 0,
      log: () => undefined,
      tailnet: { binding, machine: "mac-mini", clock: () => 1_000 },
    });
    try {
      expect(binding.options[0]?.hostname).toBe("operad-serve");
      const config = binding.node.serveConfigs.at(-1);
      const proxy = config?.Web?.["operad-serve.example.ts.net:80"]?.Handlers["/"]?.Proxy;
      expect(proxy).toStartWith("http://127.0.0.1:");
      if (proxy === undefined) throw new Error("the node has a proxy config");
      const response = await fetch(`${proxy}/v1/projects`, {
        headers: {
          "tailscale-user-login": "owner@example.com",
          "x-forwarded-for": "100.64.0.7",
          authorization: `Bearer ${token}`,
        },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ projects: [] });
    } finally {
      await serve.stop();
    }
  });
});
