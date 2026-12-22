import { describe, expect, test } from "bun:test";
import { needsHttps } from "../../src/logic/address";
import type { Choice } from "../../src/logic/host";
import { normalizeAddress, readPairing } from "../../src/logic/pairing";
import { readScannedLink } from "../../src/logic/pairlink";
import { serverFetch } from "../../src/logic/request";
import { problemOf, Session, type SessionPorts } from "../../src/logic/session";
import { setWordsLanguage, WORDS } from "../../src/logic/words";

// The Swift app's cases (ios/OperadTests/PairingTests.swift), then the other
// spellings `new URL` turns into one, and the ones it leaves alone.
const PLAIN = [
  "http://127.0.0.1:4242",
  "http://localhost:4242",
  "http://[::1]:4242",
  "http://10.1.2.3",
  "http://172.16.0.1",
  "http://172.31.255.1",
  "http://192.168.1.5:4242",
  "http://169.254.10.1",
  "http://[fd12::1]",
  "http://[fe80::1]",
  "http://mac.local:4242",
  "http://mac:4242",
  "http://0x7f.1",
  "http://3232235777",
  "http://[::ffff:127.0.0.1]",
  "http://[::ffff:7f00:1]",
  "http://[::ffff:192.168.1.5]",
  "HTTP://MAC.LOCAL",
  "http://mac.local.",
  "http://mac.local..",
  "http://mac.",
  "http://localhost.",
  "http://app.localhost",
  "http://192.168.1.5.",
  "http://192.168.1.5..",
  "http://0300.0250.1.1",
  "http://127.1",
  "http://１２７.０.０.１",
  "http://%31%32%37.0.0.1",
  "http://a。local",
  "http://[FE80::1]",
  "http://[FD12:0:0:0:0:0:0:1]",
  "http://[febf::1]",
  "http://[fd7a:115c:a1e0::1]",
  "http://user@192.168.1.5",
];

const REFUSED = [
  "http://8.8.8.8:4242",
  "http://172.32.0.1",
  "http://100.101.102.103",
  "http://[2001:db8::1]",
  "http://mac.tail1.ts.net",
  "http://example.com",
  "http://[::ffff:8.8.8.8]",
  "http://[::ffff:808:808]",
  "http://[::ffff:0:8.8.8.8]",
  "http://[::8.8.8.8]",
  "http://[64:ff9b::808:808]",
  "http://100.64.0.1",
  "http://100.127.255.255",
  "http://172.15.0.1",
  "http://169.253.0.1",
  "http://192.169.0.1",
  "http://0.0.0.0",
  "http://[::]",
  "http://[fec0::1]",
  "http://mac.tail1.ts.net.",
  "http://MAC.TAIL1.TS.NET",
  "http://example.com..",
  "http://8.8.8.8..",
  "http://134744072..",
  "http://0x08080808.",
  "http://010.0.0.1",
  "http://8.8.8.8%2e",
  "http://.",
  "http://..",
  "http://mac.local.example.com",
  "http://mac.localdomain",
  "http://192.168.1.5.example.com",
  "http://192.168.1.5@example.com",
  "http:8.8.8.8",
];

describe("plain HTTP is for this network only", () => {
  test("is taken for loopback, private and link-local addresses, .local names and names without a dot", () => {
    expect(PLAIN.filter((address) => needsHttps(address))).toEqual([]);
  });

  test("is refused for every other address", () => {
    expect(REFUSED.filter((address) => !needsHttps(address))).toEqual([]);
  });

  test("never refuses https, or another scheme", () => {
    for (const address of REFUSED) expect(needsHttps(address.replace(/^http:/i, "https:"))).toBe(false);
    expect(needsHttps("ftp://example.com")).toBe(false);
  });

  test("with the desktop's rule a tailnet address is taken too, and nothing else is", () => {
    const rule = { tailnet: true };
    const tailnet = ["http://mac.tail1.ts.net", "http://MAC.TAIL1.TS.NET.", "http://100.64.0.1", "http://100.127.255.255:8766", "http://100.101.102.103.."];
    expect(tailnet.filter((address) => needsHttps(address, rule))).toEqual([]);
    expect(PLAIN.filter((address) => needsHttps(address, rule))).toEqual([]);
    const others = REFUSED.filter((address) => !/ts\.net|\/\/100\./i.test(address));
    expect([...others, "http://100.128.0.1", "http://ts.net", "http://mac.ts.net.example.com"].filter((address) => !needsHttps(address, rule))).toEqual([]);
  });

  test("a session with the desktop's rule pairs, starts and asks at a tailnet address; without it nothing is sent", async () => {
    const address = "http://mac.tail1.ts.net";
    for (const plainHttp of [{ tailnet: true }, undefined]) {
      const sent: string[] = [];
      const items = new Map<string, string>();
      let choice: Choice = { kind: "local" };
      const ports: SessionPorts = {
        readChoice: () => Promise.resolve(choice),
        writeChoice: (next) => Promise.resolve(void (choice = next)),
        keychain: {
          get: (server) => Promise.resolve(items.get(server) ?? null),
          set: (server, token) => Promise.resolve(void items.set(server, token)),
          delete: (server) => Promise.resolve(void items.delete(server)),
        },
        local: () => Promise.resolve({ state: "declined" }),
        fetch: (url) => {
          sent.push(url);
          return Promise.resolve(Response.json({ projects: [], bots: [] }));
        },
        ...(plainHttp === undefined ? {} : { plainHttp }),
      };
      const session = new Session(ports);
      const paired = await session.pair({ address: "mac.tail1.ts.net", token: "made-up-token" });
      if (plainHttp === undefined) {
        expect(paired).toEqual({ state: "failed", message: WORDS.plainHttp });
        expect(sent).toEqual([]);
        continue;
      }
      expect(paired).toEqual({ state: "running", kind: "remote", url: address });
      expect(await session.saved()).toBe(address);
      expect(await session.start(true)).toEqual({ state: "running", kind: "remote", url: address });
      await session.client()?.listBots();
      expect(sent).toEqual([`${address}/v1/projects`, `${address}/v1/projects`, `${address}/v1/bots`]);
    }
  });

  test("a typed or linked address beyond this network is refused with the line, without a scheme too", () => {
    for (const address of ["8.8.8.8:8766", "mac.tail1.ts.net", "http://100.64.0.2:8766"]) {
      expect(() => normalizeAddress(address)).toThrow(WORDS.plainHttp);
      expect(() => readPairing({ address, token: "made-up-token" })).toThrow(WORDS.plainHttp);
      expect(() => readPairing({ link: `operad://pair?url=${encodeURIComponent(address)}&token=made-up-token` })).toThrow(WORDS.plainHttp);
    }
    expect(normalizeAddress("https://mac.tail1.ts.net")).toBe("https://mac.tail1.ts.net");
    expect(normalizeAddress("studio.local:8766")).toBe("http://studio.local:8766");
  });

  test("a scanned link with such an address is refused", () => {
    const scanned = (address: string) => readScannedLink(`operad://pair?url=${encodeURIComponent(address)}&token=made-up-token`);
    expect(scanned("http://8.8.8.8:8766")).toEqual({ ok: false, refusal: "plainHttp" });
    expect(scanned("http://mac.tail1.ts.net")).toEqual({ ok: false, refusal: "plainHttp" });
    expect(scanned("https://mac.tail1.ts.net").ok).toBe(true);
  });

  test("the client's fetch sends nothing to such an address", async () => {
    const sent: string[] = [];
    const fetch = serverFetch("http://example.com", (url) => {
      sent.push(url);
      return Promise.resolve(Response.json({}));
    });
    await expect(fetch("http://example.com/v1/projects", {})).rejects.toThrow(WORDS.plainHttp);
    expect(sent).toEqual([]);
  });

  test("an address saved earlier gets no request and keeps its token, and the line follows the language", async () => {
    const stored = "http://mac.tail1.ts.net";
    const sent: string[] = [];
    const items = new Map([[stored, "made-up-token"]]);
    const choice: Choice = { kind: "remote", address: stored };
    const ports: SessionPorts = {
      readChoice: () => Promise.resolve(choice),
      writeChoice: () => Promise.resolve(),
      keychain: {
        get: (server) => Promise.resolve(items.get(server) ?? null),
        set: (server, token) => Promise.resolve(void items.set(server, token)),
        delete: (server) => Promise.resolve(void items.delete(server)),
      },
      local: () => Promise.resolve({ state: "declined" }),
      fetch: (url) => {
        sent.push(url);
        return Promise.resolve(Response.json({ projects: [] }));
      },
    };
    const session = new Session(ports);
    expect(await session.saved()).toBeUndefined();
    const state = await session.start(true);
    expect(state).toEqual({ state: "unpaired", address: stored, plainHttp: true });
    expect(session.client()).toBeUndefined();
    expect(sent).toEqual([]);
    expect(items.get(stored)).toBe("made-up-token");
    try {
      expect(problemOf(state)).toBe(WORDS.plainHttp);
      setWordsLanguage("zh-Hans");
      expect(problemOf(state)).toBe("HTTP 只能用于本网络里的地址：私有 IP、.local 名字，或不带点的名字。这个地址请用 https。");
    } finally {
      setWordsLanguage("en");
    }
  });
});
