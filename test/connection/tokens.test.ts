import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import {
  AlreadyExistsError,
  createClientToken,
  listClientTokens,
  markClientTokenUsed,
  openStore,
  replaceClientToken,
  verifyClientToken,
  type Store,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { follow, httpFixture, raw } from "./http-support.ts";

afterAll(cleanupTempRoots);

async function refusedWith(promise: Promise<unknown>): Promise<{ status: number; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof OperadApiError) return { status: error.status, message: error.message };
    throw error;
  }
  throw new Error("the request was not refused");
}

const ping = { jsonrpc: "2.0", id: 1, method: "ping" };

function mcpPing(url: string, token: string): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(ping),
  });
}

describe("client tokens over HTTP", () => {
  test("lists name, created and last used, never a secret", async () => {
    const f = await httpFixture();
    const listed = await f.api.listClientTokens();
    const desktop = listed.clients.find((item) => item.name === "desktop");
    expect(desktop).toBeDefined();
    expect(desktop?.createdAt).toEqual(expect.any(Number));
    expect(desktop?.lastUsedAt).toEqual(expect.any(Number));
    expect(Object.keys(desktop ?? {}).sort()).toEqual(["createdAt", "lastUsedAt", "name"]);
    const text = JSON.stringify(listed);
    expect(text).not.toContain(f.token);
    expect(text).not.toContain("\"hash\"");
    await f.stop();
  });

  test("records last use at most once a minute on the injected clock", async () => {
    const f = await httpFixture();
    const start = 1_000_000;
    f.setNow(start);
    await f.api.listProjects();
    const desktop = async () =>
      (await f.api.listClientTokens()).clients.find((item) => item.name === "desktop")?.lastUsedAt;
    expect(await desktop()).toBe(start);
    f.setNow(start + 59_999);
    await f.api.listProjects();
    expect(await desktop()).toBe(start);
    f.setNow(start + 60_000);
    await f.api.listProjects();
    expect(await desktop()).toBe(start + 60_000);
    await f.stop();
  });

  test("renaming keeps the token working under its new name", async () => {
    const f = await httpFixture();
    const renamed = await f.api.renameClientToken("desktop", { name: "mac" });
    expect(renamed).toMatchObject({ name: "mac", createdAt: expect.any(Number) });
    expect((await f.api.listProjects()).projects).toHaveLength(1);
    const names = (await f.api.listClientTokens()).clients.map((item) => item.name);
    expect(names).toEqual(["mac"]);
    expect((await refusedWith(f.api.renameClientToken("desktop", { name: "other" }))).status).toBe(404);
    await f.stop();
  });

  test("a renamed token is refused after it is revoked under its new name", async () => {
    const f = await httpFixture();
    await f.api.renameClientToken("desktop", { name: "mac" });
    expect((await f.api.listProjects()).projects).toHaveLength(1);
    expect((await f.api.revokeClientToken("mac")).name).toBe("mac");
    expect((await refusedWith(f.api.listProjects())).status).toBe(401);
    await f.stop();
  });

  test("unknown names are 404 and renaming onto an existing name is 409", async () => {
    const f = await httpFixture();
    createClientToken(f.store, { client: "phone" });
    expect((await refusedWith(f.api.renameClientToken("missing", { name: "other" }))).status).toBe(404);
    expect((await refusedWith(f.api.revokeClientToken("missing"))).status).toBe(404);
    expect((await refusedWith(f.api.revokeSessionToken("missing"))).status).toBe(404);
    expect((await refusedWith(f.api.renameClientToken("desktop", { name: "phone" }))).status).toBe(409);
    expect((await f.api.listProjects()).projects).toHaveLength(1);
    expect((await f.api.listClientTokens()).clients.map((item) => item.name)).toEqual(["desktop", "phone"]);
    await f.stop();
  });

  test("revoking refuses the next request and ends its open stream", async () => {
    const f = await httpFixture();
    expect((await f.api.listProjects()).projects).toHaveLength(1);
    const stream = await follow(f, "bot-helper");
    expect((await f.api.revokeClientToken("desktop")).name).toBe("desktop");
    expect(await stream.next()).toBeUndefined();
    expect((await refusedWith(f.api.listProjects())).status).toBe(401);
    await f.stop();
  });

  test("any client can list, rename and revoke every client and session", async () => {
    const f = await httpFixture();
    const phone = createClientToken(f.store, { client: "phone" }).token;
    const phoneApi = f.client(phone);
    expect((await phoneApi.listClientTokens()).clients.map((item) => item.name)).toEqual(["desktop", "phone"]);
    expect((await phoneApi.renameClientToken("desktop", { name: "mac" })).name).toBe("mac");
    expect((await phoneApi.listSessionTokens()).sessions.map((item) => item.name)).toEqual(["lead"]);
    await phoneApi.revokeClientToken("mac");
    expect((await refusedWith(f.api.listProjects())).status).toBe(401);
    await phoneApi.revokeSessionToken("lead");
    expect((await mcpPing(f.server.url, f.session)).status).toBe(401);
    expect((await phoneApi.listClientTokens()).clients.map((item) => item.name)).toEqual(["phone"]);
    await f.stop();
  });

  test("a session token is refused on /v1/clients and a client token on /mcp", async () => {
    const f = await httpFixture();
    expect((await raw(f, "GET", "/v1/clients", f.session)).status).toBe(401);
    expect((await mcpPing(f.server.url, f.token)).status).toBe(401);
    await f.stop();
  });
});

describe("session tokens over HTTP", () => {
  test("lists name, projects, created and last used, never a secret", async () => {
    const f = await httpFixture();
    expect((await mcpPing(f.server.url, f.session)).status).toBe(200);
    const listed = await f.api.listSessionTokens();
    const lead = listed.sessions.find((item) => item.name === "lead");
    expect(lead).toEqual({
      name: "lead",
      projects: ["alpha"],
      createdAt: expect.any(Number),
      lastUsedAt: expect.any(Number),
    });
    const text = JSON.stringify(listed);
    expect(text).not.toContain(f.session);
    expect(text).not.toContain("\"hash\"");
    await f.stop();
  });

  test("records session last use at most once a minute on the injected clock", async () => {
    const f = await httpFixture();
    const start = 2_000_000;
    f.setNow(start);
    await mcpPing(f.server.url, f.session);
    const lead = async () =>
      (await f.api.listSessionTokens()).sessions.find((item) => item.name === "lead")?.lastUsedAt;
    expect(await lead()).toBe(start);
    f.setNow(start + 59_999);
    await mcpPing(f.server.url, f.session);
    expect(await lead()).toBe(start);
    f.setNow(start + 60_000);
    await mcpPing(f.server.url, f.session);
    expect(await lead()).toBe(start + 60_000);
    await f.stop();
  });

  test("revoking refuses the next request and ends its open stream", async () => {
    const f = await httpFixture();
    const abort = new AbortController();
    const response = await fetch(f.server.url, {
      headers: { authorization: `Bearer ${f.session}`, accept: "text/event-stream" },
      signal: abort.signal,
    });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("no stream");
    try {
      const opened = await reader.read();
      expect(opened.done).toBe(false);
      const ended = reader.read();
      expect((await f.api.revokeSessionToken("lead")).name).toBe("lead");
      expect((await ended).done).toBe(true);
    } finally {
      abort.abort();
    }
    expect((await mcpPing(f.server.url, f.session)).status).toBe(401);
    expect((await f.api.listSessionTokens()).sessions).toEqual([]);
    await f.stop();
  });
});

describe("token store writes", () => {
  test("replacing a client token makes the old token stop working", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "store.sqlite") });
    try {
      const first = replaceClientToken(store, { client: "desktop" }).token;
      const second = replaceClientToken(store, { client: "desktop" }).token;
      expect(second).not.toBe(first);
      expect(verifyClientToken(store, first)).toBeUndefined();
      expect(verifyClientToken(store, second)?.client).toBe("desktop");
      expect(listClientTokens(store).map((item) => item.client)).toEqual(["desktop"]);
    } finally {
      store.close();
    }
  });

  test("creating a client token fails when its name exists and keeps the first token", async () => {
    const root = await tempRoot();
    const path = join(root, "store.sqlite");
    const first = openStore({ path });
    const second = openStore({ path });
    try {
      const token = createClientToken(first, { client: "phone" }).token;
      expect(() => createClientToken(second, { client: "phone" })).toThrow(AlreadyExistsError);
      expect(verifyClientToken(first, token)?.client).toBe("phone");
      expect(listClientTokens(first).map((item) => item.client)).toEqual(["phone"]);
    } finally {
      first.close();
      second.close();
    }
  });

  test("recording last use keeps a token paired at the same moment", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "store.sqlite"), clock: () => 100 });
    try {
      const first = createClientToken(store, { client: "desktop" }, () => 100);
      let armed = true;
      let paired = "";
      const inject = (): void => {
        if (!armed) return;
        armed = false;
        paired = replaceClientToken(store, { client: "desktop" }, () => 50).token;
      };
      // The old read-then-write style sees the old row in get, then a pair
      // lands, then the write puts the old row back. The atomic update never
      // rewrites the hash or creation time, so the paired token survives.
      const racing: Store = {
        append: (facts, options) => store.append(facts, options),
        read: (options) => store.read(options),
        readSync: (options) => store.readSync(options),
        watch: (listener, options) => store.watch(listener, options),
        lastSeq: () => store.lastSeq(),
        put: (type, id, data, cause) => store.put(type, id, data, cause),
        insert: (type, id, data, cause) => store.insert(type, id, data, cause),
        update: (type, id, change, cause) => {
          if (type === "client-token") inject();
          return store.update(type, id, change, cause);
        },
        get: (type, id) => {
          const found = store.get(type, id);
          if (type === "client-token") inject();
          return found;
        },
        list: (type, options) => store.list(type, options),
        purge: (objects, cause) => store.purge(objects, cause),
        archivable: (options) => store.archivable(options),
        emptyFacts: (seqs, beforeCommit) => store.emptyFacts(seqs, beforeCommit),
        remove: (type, id, cause) => store.remove(type, id, cause),
        putMany: (writes, cause) => store.putMany(writes, cause),
        versions: (type) => store.versions(type),
        changedIds: (type, after) => store.changedIds(type, after),
        latestSeqs: (type, after) => store.latestSeqs(type, after),
        changeStamp: (type) => store.changeStamp(type),
        snapshot: (work) => store.snapshot(work),
        close: () => store.close(),
      };
      markClientTokenUsed(racing, "desktop", () => 200);
      expect(verifyClientToken(store, paired)).toMatchObject({ client: "desktop" });
      expect(verifyClientToken(store, first.token)).toBeUndefined();
      expect(listClientTokens(store)[0]?.lastUsedAt).toBe(200);
    } finally {
      store.close();
    }
  });
});
