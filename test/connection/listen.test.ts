import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import {
  LISTEN_SETTINGS,
  REMOTE_REFUSAL,
  Terminals,
  checkListenAddresses,
  lanAddresses,
  listenSettingsPath,
  originOf,
  readListenSettings,
} from "../../src/connection/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { injectableListen } from "../injectable-listener.ts";
import { httpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

const HERE = { en0: [{ address: "192.168.1.20" }, { address: "fd12:3456::7" }], lo0: [{ address: "127.0.0.1" }, { address: "::1" }] };

/** A private address of this machine's own interfaces, when it has one. */
function realPrivateAddress(): string | undefined {
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.family === "IPv4" && lanAddresses([entry.address]).length > 0) return entry.address;
    }
  }
  return undefined;
}

const lan = realPrivateAddress();
const withLan = lan === undefined ? test.skip : test;
// Skipped when this machine has no private IPv4 interface address (a CI-like run): a real request needs one.
if (lan === undefined) console.log("skipping the real-interface tests: this machine has no private address");

describe("the addresses the server listens on", () => {
  test("a missing file is 127.0.0.1 only, and the file's list is read as given", async () => {
    const home = await tempRoot();
    expect(await readListenSettings(home)).toEqual({ ok: true, addresses: ["127.0.0.1"] });
    writeFileSync(listenSettingsPath(home), JSON.stringify({ addresses: [" 192.168.1.20 "] }));
    expect(await readListenSettings(home)).toEqual({ ok: true, addresses: ["192.168.1.20"] });
    writeFileSync(listenSettingsPath(home), JSON.stringify({ address: ["192.168.1.20"] }));
    const unknown = await readListenSettings(home);
    expect(unknown.ok).toBe(false);
    writeFileSync(listenSettingsPath(home), JSON.stringify({ addresses: "192.168.1.20" }));
    expect((await readListenSettings(home)).ok).toBe(false);
    writeFileSync(listenSettingsPath(home), "{");
    expect((await readListenSettings(home)).ok).toBe(false);
  });

  test("the schema file in the package says what the settings schema says", () => {
    const file = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "..", "src", "connection", "listen.schema.json"), "utf8"),
    ) as Record<string, unknown>;
    const { $schema, $id, title, description, ...schema } = file;
    expect([typeof $schema, typeof $id, typeof title, typeof description]).toEqual(["string", "string", "string", "string"]);
    expect(schema).toEqual(LISTEN_SETTINGS as Record<string, unknown>);
  });

  test("127.0.0.1 always comes first, once; a private address of this machine is kept", () => {
    expect(checkListenAddresses([], HERE)).toEqual({ ok: true, addresses: ["127.0.0.1"] });
    expect(checkListenAddresses(["192.168.1.20", "127.0.0.1", "192.168.1.20"], HERE)).toEqual({
      ok: true,
      addresses: ["127.0.0.1", "192.168.1.20"],
    });
    expect(checkListenAddresses(["fd12:3456:0:0:0:0:0:7", "::1"], HERE)).toEqual({
      ok: true,
      addresses: ["127.0.0.1", "fd12:3456:0:0:0:0:0:7", "::1"],
    });
  });

  test("0.0.0.0, :: and a public address are refused with one line naming the address", () => {
    for (const address of ["0.0.0.0", "::", "8.8.8.8", "172.32.0.1", "2001:db8::1", "::ffff:192.168.1.20", "not an address"]) {
      const result = checkListenAddresses(["192.168.1.20", address], { ...HERE, en1: [{ address }] });
      if (result.ok) throw new Error(`${address} was accepted`);
      expect(result.message.startsWith(`cannot listen on ${address}: `)).toBe(true);
      expect(result.message).not.toContain("\n");
    }
  });

  test("a private address no interface has is refused", () => {
    const result = checkListenAddresses(["10.9.8.7"], HERE);
    const reason = "this machine has no such address";
    expect(result).toEqual({ ok: false, message: `cannot listen on 10.9.8.7: ${reason}`, index: 0, reason });
    expect(checkListenAddresses(["127.0.0.2"], HERE).ok).toBe(false);
  });

  test("the private ranges are 10/8, 172.16/12, 192.168/16 and fc00::/7", () => {
    const all = ["10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.0.1", "fc00::1", "fdff::1"];
    const interfaces = { en0: all.map((address) => ({ address })) };
    expect(checkListenAddresses(all, interfaces)).toEqual({ ok: true, addresses: ["127.0.0.1", ...all] });
    expect(lanAddresses([...all, "127.0.0.1", "::1", "172.15.0.1", "172.32.0.1", "11.0.0.1", "fe80::1"])).toEqual(all);
  });

  test("an address is written into a URL with brackets when it is IPv6", () => {
    expect(originOf("192.168.1.20", 8766)).toBe("http://192.168.1.20:8766");
    expect(originOf("fd12::7", 8766)).toBe("http://[fd12::7]:8766");
  });
});

describe("a server on addresses", () => {
  test("by default it listens on 127.0.0.1 only", async () => {
    const f = await httpFixture();
    try {
      expect(f.server.origins).toEqual([f.server.origin]);
      expect(f.server.origin.startsWith("http://127.0.0.1:")).toBe(true);
      expect((await fetch(`${f.server.origin}/v1/projects`, { headers: { authorization: `Bearer ${f.token}` } })).status).toBe(200);
    } finally {
      await f.stop();
    }
  });

  test("a configured private address serves with its token and refuses terminals without skipping", async () => {
    const injected = injectableListen();
    const terminals = new Terminals({
      projectFolder: () => undefined,
      start: () => {
        throw new Error("a terminal started for a request from the network");
      },
    });
    const f = await httpFixture({ terminals }, ["192.168.1.20"], injected.listen);
    try {
      const port = new URL(f.server.origin).port;
      expect(injected.hosts).toEqual(["127.0.0.1", "192.168.1.20"]);
      expect(f.server.origins).toEqual([f.server.origin, `http://192.168.1.20:${port}`]);
      const host = { host: `192.168.1.20:${port}` };
      const through = `http://127.0.0.1:${port}/v1/projects`;
      expect((await fetch(through, { headers: { ...host, authorization: `Bearer ${f.token}` } })).status).toBe(200);
      expect((await fetch(through, { headers: host })).status).toBe(401);
      const refused = await fetch(`http://127.0.0.1:${port}/v1/terminals`, {
        method: "POST",
        headers: { ...host, authorization: `Bearer ${f.token}`, "content-type": "application/json" },
        body: JSON.stringify({ cols: 80, rows: 24 }),
      });
      expect(refused.status).toBe(403);
      expect(await refused.text()).toContain(REMOTE_REFUSAL);
      const list = await fetch(`http://127.0.0.1:${port}/v1/terminals`, {
        headers: { ...host, authorization: `Bearer ${f.token}` },
      });
      expect(list.status).toBe(403);
    } finally {
      await f.stop();
      await terminals.stop();
    }
  });

  withLan("a configured private address takes a request with the token and refuses one without it", async () => {
    if (lan === undefined) return;
    const f = await httpFixture({}, [lan]);
    try {
      const port = new URL(f.server.origin).port;
      expect(f.server.origins).toEqual([f.server.origin, `http://${lan}:${port}`]);
      const through = `http://${lan}:${port}/v1/projects`;
      expect((await fetch(through, { headers: { authorization: `Bearer ${f.token}` } })).status).toBe(200);
      expect((await fetch(through)).status).toBe(401);
      expect((await fetch(through, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    } finally {
      await f.stop();
    }
  });

  withLan("a terminal route refuses a request that came through the LAN address", async () => {
    if (lan === undefined) return;
    const terminals = new Terminals({
      projectFolder: () => undefined,
      start: () => {
        throw new Error("a terminal started for a request from the network");
      },
    });
    const f = await httpFixture({ terminals }, [lan]);
    try {
      const port = new URL(f.server.origin).port;
      const response = await fetch(`http://${lan}:${port}/v1/terminals`, {
        method: "POST",
        headers: { authorization: `Bearer ${f.token}`, "content-type": "application/json" },
        body: JSON.stringify({ cols: 80, rows: 24 }),
      });
      expect(response.status).toBe(403);
      expect(await response.text()).toContain(REMOTE_REFUSAL);
      const list = await fetch(`http://${lan}:${port}/v1/terminals`, { headers: { authorization: `Bearer ${f.token}` } });
      expect(list.status).toBe(403);
    } finally {
      await f.stop();
      await terminals.stop();
    }
  });
});
