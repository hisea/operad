// The connection on its own (`nsh test connection.test.tsx`): the ports are
// maps and a made-up fetch; the server is never reached.
import { expect, test } from "nsh/test";
import { Connection } from "./connection";
import { SERVER, TOKEN } from "./stand-in";

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("a pairing waits for the forget that a 401 started", async () => {
  const keychain = new Map<string, string>();
  let storage: string | undefined;
  let refuse = false;
  let reads = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const connection = new Connection({
    readChoice: () => Promise.resolve(storage === undefined ? { kind: "local" } : { kind: "remote", address: storage }),
    writeChoice: (choice) => {
      storage = choice.kind === "remote" ? choice.address : undefined;
      return Promise.resolve();
    },
    keychain: {
      get: (server) => Promise.resolve(keychain.get(server) ?? null),
      set: (server, token) => Promise.resolve(void keychain.set(server, token)),
      delete: (server) => Promise.resolve(void keychain.delete(server)),
    },
    local: () => Promise.resolve({ state: "declined" }),
    fetch: (url) => {
      reads += 1;
      if (refuse || !String(url).startsWith(SERVER)) return Promise.resolve(json(401, { message: "the token is not known" }));
      if (String(url).endsWith("/v1/inbox")) return Promise.resolve(json(200, { items: [] }));
      if (String(url).endsWith("/v1/events")) return Promise.resolve(new Response("", { status: 200, headers: { "content-type": "text/event-stream" } }));
      if (String(url).endsWith("/v1/projects")) return Promise.resolve(json(200, { projects: [] }));
      return Promise.resolve(json(200, { bots: [] }));
    },
    forget: async () => {
      await gate;
      keychain.clear();
      storage = undefined;
    },
  });
  await connection.pair({ address: SERVER, token: TOKEN });
  expect(connection.state()?.state).toBe("running");
  refuse = true;
  await connection.client()?.readInbox().catch(() => undefined);
  expect(connection.state()?.state).toBe("unpaired");
  refuse = false;
  const before = reads;
  const pairing = connection.pair({ address: SERVER, token: TOKEN });
  await Promise.resolve();
  expect(reads).toBe(before);
  release();
  await pairing;
  expect(connection.state()?.state).toBe("running");
  expect(keychain.get(SERVER)).toBe(TOKEN);
});

test("a late 401 of a request from before a new pairing does not unpair the new one", async () => {
  const keychain = new Map<string, string>();
  let storage: string | undefined;
  let late: () => void = () => undefined;
  let holdNext = false;
  const connection = new Connection({
    readChoice: () => Promise.resolve(storage === undefined ? { kind: "local" } : { kind: "remote", address: storage }),
    writeChoice: (choice) => {
      storage = choice.kind === "remote" ? choice.address : undefined;
      return Promise.resolve();
    },
    keychain: {
      get: (server) => Promise.resolve(keychain.get(server) ?? null),
      set: (server, token) => Promise.resolve(void keychain.set(server, token)),
      delete: (server) => Promise.resolve(void keychain.delete(server)),
    },
    local: () => Promise.resolve({ state: "declined" }),
    fetch: (url) => {
      if (holdNext && String(url).endsWith("/v1/inbox")) {
        holdNext = false;
        return new Promise<Response>((resolve) => {
          late = () => resolve(json(401, { message: "the token is not known" }));
        });
      }
      if (String(url).endsWith("/v1/inbox")) return Promise.resolve(json(200, { items: [] }));
      if (String(url).endsWith("/v1/events")) return Promise.resolve(new Response("", { status: 200, headers: { "content-type": "text/event-stream" } }));
      if (String(url).endsWith("/v1/projects")) return Promise.resolve(json(200, { projects: [] }));
      return Promise.resolve(json(200, { bots: [] }));
    },
    forget: () => {
      keychain.clear();
      storage = undefined;
      return Promise.resolve();
    },
  });
  await connection.pair({ address: SERVER, token: TOKEN });
  holdNext = true;
  const old = connection.client()?.readInbox().catch(() => undefined);
  await connection.pair({ address: SERVER, token: TOKEN });
  expect(connection.state()?.state).toBe("running");
  late();
  await old;
  expect(connection.state()?.state).toBe("running");
  expect(keychain.get(SERVER)).toBe(TOKEN);
});
