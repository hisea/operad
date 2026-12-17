import { afterAll, describe, expect, test } from "bun:test";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { cleanupTempRoots } from "../support.ts";
import { follow, httpFixture } from "./http-support.ts";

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

  test("revoking refuses the next request and ends its open stream", async () => {
    const f = await httpFixture();
    expect((await f.api.listProjects()).projects).toHaveLength(1);
    const stream = await follow(f, "project-alpha");
    expect((await f.api.revokeClientToken("desktop")).name).toBe("desktop");
    expect(await stream.next()).toBeUndefined();
    expect((await refusedWith(f.api.listProjects())).status).toBe(401);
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
