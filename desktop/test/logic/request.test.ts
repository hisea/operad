import { afterAll, describe, expect, test } from "bun:test";
import { operadClient } from "../../src/api/operad-api";
import { REFUSED_LINE, serverFetch, type Fetch } from "../../src/logic/request";

// Two real servers: the paired one, which redirects, and another origin that
// records every authorization header it is sent.
const seen: (string | null)[] = [];
const other = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    seen.push(request.headers.get("authorization"));
    return Response.json({ projects: [] });
  },
});
const paired = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/v1/projects") return Response.redirect(`http://127.0.0.1:${other.port}/v1/projects`, 302);
    if (path === "/v1/bots") return Response.json({ bots: [] });
    return new Response("not found", { status: 404 });
  },
});
afterAll(() => {
  void other.stop(true);
  void paired.stop(true);
});
const base = `http://127.0.0.1:${paired.port}`;

describe("serverFetch", () => {
  test("sends the generated client's request to the paired server's /v1/", async () => {
    const client = operadClient({ baseUrl: base, token: "t-1", fetch: serverFetch(base, (url, init) => fetch(url, init)) });
    expect(await client.listBots()).toEqual({ bots: [] });
  });

  test("never follows a redirect, so the token reaches no other origin", async () => {
    const client = operadClient({ baseUrl: base, token: "t-1", fetch: serverFetch(base, (url, init) => fetch(url, init)) });
    await expect(client.listProjects()).rejects.toThrow(REFUSED_LINE);
    expect(seen).toEqual([]);
  });

  test("refuses another origin, a path outside /v1/ and a path that names another host", async () => {
    const sent: string[] = [];
    const record: Fetch = (url) => {
      sent.push(url);
      return Promise.resolve(Response.json({}));
    };
    const guarded = serverFetch("http://127.0.0.1:8766", record);
    for (const url of [
      "http://evil.example/v1/projects",
      "http://127.0.0.1:8767/v1/projects",
      "http://127.0.0.1:8766/health",
      "http://127.0.0.1:8766//evil.example/v1/x",
      "http://127.0.0.1:8766/v1/../admin",
      "http://127.0.0.1:8766@evil.example/v1/projects",
    ]) {
      await expect(guarded(url, { method: "GET" })).rejects.toThrow(REFUSED_LINE);
    }
    await guarded("http://127.0.0.1:8766/v1/projects", { method: "GET" });
    expect(sent).toEqual(["http://127.0.0.1:8766/v1/projects"]);
  });

  test("asks the platform not to follow redirects", async () => {
    let redirect: string | undefined;
    const guarded = serverFetch("http://127.0.0.1:8766", (_url, init) => {
      redirect = init.redirect;
      return Promise.resolve(Response.json({}));
    });
    await guarded("http://127.0.0.1:8766/v1/projects", { method: "GET" });
    expect(redirect).toBe("manual");
  });
});
