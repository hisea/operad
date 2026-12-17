import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Connection } from "../../src/bun/connection";
import { serverAddress } from "../../src/logic/request";
import type { RunResult, Runner } from "../../src/bun/run";
import { KEYCHAIN_SERVICE, securityKeychain, type SecretStore } from "../../src/bun/secrets";
import { fileSettings } from "../../src/bun/settings";
import type { HostEvent } from "../../src/logic/host";

/** A `security` command that keeps what it is given, as the keychain would. */
function fakeSecurity(): { readonly run: Runner; readonly calls: { readonly args: readonly string[]; readonly input?: string }[] } {
  const items = new Map<string, string>();
  const calls: { readonly args: readonly string[]; readonly input?: string }[] = [];
  const run: Runner = async (cmd, options = {}): Promise<RunResult> => {
    calls.push({ args: [...cmd], ...(options.input === undefined ? {} : { input: options.input }) });
    if (cmd[1] === "-i") {
      const added = /-s "([^"]*)" -a "([^"]*)" -w "([^"]*)"/.exec(options.input ?? "");
      if (added !== null) items.set(`${added[1]}|${added[2]}`, added[3] ?? "");
      return { code: 0, stdout: "", stderr: "" };
    }
    const key = `${cmd[cmd.indexOf("-s") + 1]}|${cmd[cmd.indexOf("-a") + 1]}`;
    if (cmd[1] === "find-generic-password") {
      const found = items.get(key);
      return found === undefined ? { code: 44, stdout: "", stderr: "not found" } : { code: 0, stdout: `${found}\n`, stderr: "" };
    }
    items.delete(key);
    return { code: 0, stdout: "", stderr: "" };
  };
  return { run, calls };
}

/** A server that takes one token, and answers a stream with what the test writes. */
function fakeServer(token: string) {
  const seen: { readonly url: string; readonly authorization: string | null }[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const authorization = new Headers(init.headers).get("authorization");
    seen.push({ url, authorization });
    if (authorization !== `Bearer ${token}`) return Response.json({ message: "this request has no valid token" }, { status: 401 });
    if (url.endsWith("/events")) {
      return new Response(new ReadableStream<Uint8Array>({ start: (controller) => void (stream = controller) }), { status: 200 });
    }
    return Response.json({ projects: [] });
  };
  return {
    fetch,
    seen,
    write: (text: string) => stream?.enqueue(new TextEncoder().encode(text)),
    end: () => stream?.close(),
  };
}

function setup(server: ReturnType<typeof fakeServer>, secrets?: SecretStore, folder = mkdtempSync(join(tmpdir(), "desktop-connection-"))) {
  const security = fakeSecurity();
  const events: HostEvent[] = [];
  let ended: (event: HostEvent) => void = () => undefined;
  const end = new Promise<HostEvent>((resolve) => (ended = resolve));
  const connection = new Connection({
    settings: fileSettings(join(folder, "desktop.json")),
    secrets: secrets ?? securityKeychain(security.run),
    local: async () => ({ state: "running", url: "http://127.0.0.1:8766", token: "local-token" }),
    emit: (event) => {
      events.push(event);
      if (event.kind === "end") ended(event);
    },
    fetch: server.fetch,
  });
  return { folder, security, events, connection, end };
}

describe("pairing", () => {
  test("stores the token in the keychain where the old app stored it, and remembers the server", async () => {
    const server = fakeServer("operad_secret");
    const { folder, security, connection } = setup(server);
    const state = await connection.pair({ link: "operad://pair?url=http%3A%2F%2Fstudio.local%3A8766&token=operad_secret" });
    expect(state).toEqual({ state: "running", kind: "remote", url: "http://studio.local:8766" });
    const write = security.calls.find((call) => call.args[1] === "-i");
    expect(write?.args).toEqual(["security", "-i"]);
    expect(write?.input).toBe(`add-generic-password -U -s "${KEYCHAIN_SERVICE}" -a "http://studio.local:8766" -w "operad_secret"\n`);
    expect(KEYCHAIN_SERVICE).toBe("io.operad.desktop");
    expect(JSON.parse(readFileSync(join(folder, "desktop.json"), "utf8"))).toEqual({ address: "http://studio.local:8766" });
    // The next start reads it back from there.
    expect(await connection.start()).toEqual({ state: "running", kind: "remote", url: "http://studio.local:8766" });
  });

  test("a token the server refuses is not kept", async () => {
    const server = fakeServer("operad_secret");
    const { folder, security, connection } = setup(server);
    const state = await connection.pair({ address: "studio.local:8766", token: "wrong" });
    expect(state).toEqual({ state: "unpaired", address: "http://studio.local:8766", message: "this request has no valid token" });
    expect(security.calls.some((call) => call.args[1] === "-i")).toBe(false);
    expect(() => readFileSync(join(folder, "desktop.json"), "utf8")).toThrow();
  });

  test("a paired server without its token asks to pair again", async () => {
    const server = fakeServer("operad_secret");
    const { connection, folder } = setup(server);
    await connection.pair({ address: "http://studio.local:8766", token: "operad_secret" });
    const empty: SecretStore = { get: async () => undefined, set: async () => undefined, delete: async () => undefined };
    const { connection: fresh } = setup(server, empty, folder);
    expect(await fresh.start()).toEqual({ state: "unpaired", address: "http://studio.local:8766" });
  });
});

describe("the window's requests", () => {
  test("go to the server in use with the shell's token, never the window's", async () => {
    const server = fakeServer("local-token");
    const { connection } = setup(server);
    await connection.start();
    const answer = await connection.request({
      id: "r1",
      path: "/v1/projects",
      method: "GET",
      headers: { authorization: "Bearer window" },
      stream: false,
    });
    expect(answer.status).toBe(200);
    expect(server.seen.at(-1)).toEqual({ url: "http://127.0.0.1:8766/v1/projects", authorization: "Bearer local-token" });
  });

  test("a path that names another host is refused, and the token goes nowhere", async () => {
    const server = fakeServer("local-token");
    const { connection } = setup(server);
    await connection.start();
    const before = server.seen.length;
    for (const path of ["@other.host/v1/x", "//other.host/v1/x", "/v1//other.host/x", "/v1/x@other.host", "/v1\\..\\x"]) {
      const answer = await connection.request({ id: "r", path, method: "GET", headers: {}, stream: false });
      expect(answer.status).toBe(400);
    }
    expect(server.seen.length).toBe(before);
  });

  test("a path outside /v1/ is refused, also through dot segments; a query may hold anything", async () => {
    const server = fakeServer("local-token");
    const { connection } = setup(server);
    await connection.start();
    const before = server.seen.length;
    for (const path of ["/mcp", "/v1/../mcp", "/v1/%2e%2e/mcp", "v1/projects"]) {
      const answer = await connection.request({ id: "r", path, method: "GET", headers: {}, stream: false });
      expect(answer.status).toBe(400);
    }
    expect(server.seen.length).toBe(before);
    expect(serverAddress("http://127.0.0.1:8766", "/v1/tasks?project=a%40b//c")).toBe("http://127.0.0.1:8766/v1/tasks?project=a%40b//c");
  });

  test("an encoded slash is allowed: it stays on the server's origin under /v1/", async () => {
    // `%2F` is not a separator to URL: the address keeps it encoded, on the
    // same host, so the token goes to the server, which answers for its own path.
    expect(serverAddress("http://127.0.0.1:8766", "/v1/%2F%2Fother")).toBe("http://127.0.0.1:8766/v1/%2F%2Fother");
    expect(serverAddress("http://127.0.0.1:8766", "/v1/chats/%2F%2Fother.host%2Fx/events")).toBe(
      "http://127.0.0.1:8766/v1/chats/%2F%2Fother.host%2Fx/events",
    );
    const server = fakeServer("local-token");
    const { connection } = setup(server);
    await connection.start();
    await connection.request({ id: "r", path: "/v1/%2F%2Fother", method: "GET", headers: {}, stream: false });
    expect(server.seen.at(-1)?.url).toBe("http://127.0.0.1:8766/v1/%2F%2Fother");
  });

  test("a stream's body comes as chunk events, then its end", async () => {
    const server = fakeServer("local-token");
    const { connection, events, end } = setup(server);
    await connection.start();
    const answer = await connection.request({ id: "s1", path: "/v1/chats/c1/events", method: "GET", headers: {}, stream: true });
    expect(answer).toEqual({ status: 200, headers: {}, body: "" });
    server.write("id: 1\ndata: {}\n\n");
    server.end();
    expect(await end).toEqual({ kind: "end", id: "s1" });
    expect(events).toEqual([
      { kind: "chunk", id: "s1", text: "id: 1\ndata: {}\n\n" },
      { kind: "end", id: "s1" },
    ]);
  });

  test("a refused token tells the window to pair again", async () => {
    const server = fakeServer("another");
    const { connection, events } = setup(server);
    await connection.start();
    await connection.request({ id: "r1", path: "/v1/inbox", method: "GET", headers: {}, stream: false });
    expect(events).toEqual([{ kind: "server", state: { state: "unpaired" } }]);
  });
});
