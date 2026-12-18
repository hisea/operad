import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { main, type CliIo } from "../../src/cli/main.ts";
import { startServe, type RunningServe } from "../../src/cli/serve.ts";
import { createClientToken, lanAddresses, listenSettingsPath } from "../../src/connection/index.ts";
import { openStore } from "../../src/store/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

const running: RunningServe[] = [];

afterEach(async () => {
  for (const serve of running.splice(0)) await serve.stop();
});

afterAll(cleanupTempRoots);

const HERE = { en0: [{ address: "192.168.1.20" }] };

function listen(home: string, addresses: readonly string[]): void {
  writeFileSync(listenSettingsPath(home), JSON.stringify({ addresses }));
}

function lanOfThisMachine(): string | undefined {
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.family === "IPv4" && lanAddresses([entry.address]).length > 0) return entry.address;
    }
  }
  return undefined;
}

describe("serve and the addresses it listens on", () => {
  test("with no setting it listens on 127.0.0.1 only", async () => {
    const home = await tempRoot();
    const serve = await startServe({ home, port: 0, log: () => undefined });
    running.push(serve);
    expect(serve.origins).toEqual([`http://127.0.0.1:${serve.port}`]);
  });

  for (const [what, address, interfaces] of [
    ["0.0.0.0", "0.0.0.0", HERE],
    ["a public address", "8.8.8.8", HERE],
    ["an address no interface has", "10.9.8.7", HERE],
  ] as const) {
    test(`${what} makes serve refuse to start, before it listens`, async () => {
      const home = await tempRoot();
      listen(home, ["192.168.1.20", address]);
      const error = await startServe({ home, port: 0, log: () => undefined, interfaces }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error instanceof Error ? error.message : error).toStartWith(`cannot listen on ${address}: `);
      expect(error instanceof Error ? error.message : "").not.toContain("\n");
      expect(existsSync(join(home, "serve.json"))).toBe(false);
      // The home's lock was given back: a serve with the setting fixed starts.
      listen(home, []);
      running.push(await startServe({ home, port: 0, log: () => undefined }));
    });
  }

  test("a listen file that is not valid stops serve with a line naming the file", async () => {
    const home = await tempRoot();
    writeFileSync(listenSettingsPath(home), "[]");
    const error = await startServe({ home, port: 0, log: () => undefined }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error instanceof Error ? error.message : error).toContain("listen.json");
  });

  const lan = lanOfThisMachine();
  (lan === undefined ? test.skip : test)("a configured private address answers with a token and not without", async () => {
    if (lan === undefined) return;
    const home = await tempRoot();
    listen(home, [lan]);
    const serve = await startServe({ home, port: 0, log: () => undefined });
    running.push(serve);
    expect(serve.origins).toEqual([`http://127.0.0.1:${serve.port}`, `http://${lan}:${serve.port}`]);
    const store = openStore({ path: join(home, "store.sqlite") });
    const token = (() => {
      try {
        return createClientToken(store, { client: "phone" }).token;
      } finally {
        store.close();
      }
    })();
    const url = `http://${lan}:${serve.port}/v1/projects`;
    expect((await fetch(url, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await fetch(url)).status).toBe(401);
  });
});

interface Output {
  readonly io: CliIo;
  text(): string;
  errors(): string;
}

function capture(): Output {
  let out = "";
  let err = "";
  return {
    io: { write: (text) => void (out += text), error: (text) => void (err += text) },
    text: () => out,
    errors: () => err,
  };
}

async function pair(home: string, ...args: string[]): Promise<Output> {
  const output = capture();
  const code = await main(["pair", "--port", "9000", "--show-token", ...args], {}, { home, io: output.io, isTTY: false });
  expect(code).toBe(0);
  return output;
}

describe("operad pair and the addresses", () => {
  test("with no setting it pairs on 127.0.0.1 and says nothing of addresses", async () => {
    const home = await tempRoot();
    const output = await pair(home);
    expect(output.text().split("\n")[0]).toBe("url http://127.0.0.1:9000");
    expect(output.errors()).toBe("");
  });

  test("it pairs on the configured address and says which it chose", async () => {
    const home = await tempRoot();
    listen(home, ["192.168.1.20"]);
    const output = await pair(home);
    expect(output.text().split("\n")[0]).toBe("url http://192.168.1.20:9000");
    expect(output.errors()).toContain("192.168.1.20");
    // The token is in the output as before, and nowhere else.
    expect(output.errors()).not.toContain("token");
  });

  test("with several it uses the first and says how many there were", async () => {
    const home = await tempRoot();
    listen(home, ["10.0.0.5", "192.168.1.20"]);
    const output = await pair(home);
    expect(output.text().split("\n")[0]).toBe("url http://10.0.0.5:9000");
    expect(output.errors()).toContain("10.0.0.5, the first of 2");
  });

  test("an address given with --url wins", async () => {
    const home = await tempRoot();
    listen(home, ["192.168.1.20"]);
    const output = await pair(home, "--url", "http://studio.example:1234");
    expect(output.text().split("\n")[0]).toBe("url http://studio.example:1234");
    expect(output.errors()).toBe("");
  });
});
