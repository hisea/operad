import { afterAll, afterEach, expect, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  libraryMissingMessage,
  startTailnet,
  tailnetLoginItem,
  type TailscaleRuntime,
  type TailscaleSettings,
} from "../../../src/connection/tailnet/index.ts";
import { startServe, type RunningServe } from "../../../src/cli/serve.ts";
import { createClientToken, openStore, type TailscaleBinding } from "../../../src/index.ts";
import { TAILNET_CHANGE_REFUSAL } from "../../../src/connection/resources.ts";
import { injectableListen } from "../../injectable-listener.ts";
import { cleanupTempRoots, tempRoot } from "../../support.ts";
import { FakeBinding, testStore } from "./support.ts";

afterAll(cleanupTempRoots);

const running: RunningServe[] = [];
afterEach(async () => {
  for (const serve of running.splice(0)) await serve.stop();
});

interface World {
  readonly home: string;
  readonly binding: FakeBinding | TailscaleBinding;
  readonly logs: string[];
  readonly serve: RunningServe;
  readonly token: string;
  readonly origin: string;
  readonly proxy: () => string;
}

async function world(
  options: {
    readonly binding?: FakeBinding | TailscaleBinding | undefined;
    readonly project?: boolean | undefined;
    readonly tailnet?: Partial<NonNullable<Parameters<typeof startServe>[0]["tailnet"]>> | undefined;
  } = {},
): Promise<World> {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home);
  if (options.project === true) {
    const alpha = join(root, "alpha");
    mkdirSync(alpha);
    writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { alpha: { path: alpha } } }));
  }
  const store = openStore({ path: join(home, "store.sqlite") });
  const { token } = createClientToken(store, { client: "desktop" });
  store.close();
  const binding = options.binding ?? new FakeBinding();
  const logs: string[] = [];
  const serve = await startServe({
    home,
    port: 0,
    log: (line) => logs.push(line),
    tailnet: { binding, machine: "mac-mini", clock: () => 1_000, ...options.tailnet },
  });
  running.push(serve);
  const origin = serve.origins[0] ?? "";
  const proxy = (): string => {
    const configs = (binding as FakeBinding).node.serveConfigs;
    const config = configs.at(-1);
    const web = config?.Web;
    if (web === undefined) throw new Error("the node has no serve config");
    for (const entry of Object.values(web)) {
      const url = entry.Handlers["/"]?.Proxy;
      if (url !== undefined) return url;
    }
    throw new Error("the node has no proxy");
  };
  return { home, binding, logs, serve, token, origin, proxy };
}

async function api(
  w: World,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  const response = await fetch(`${w.origin}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${w.token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

function setTailnet(w: World, value: unknown): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  return api(w, "PUT", "/v1/settings/tailnet", value);
}

function readTailnet(w: World): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  return api(w, "GET", "/v1/settings/tailnet");
}

function logOut(w: World): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  return api(w, "POST", "/v1/settings/tailnet/log-out");
}

function tailnetFile(w: World): Record<string, unknown> {
  return JSON.parse(readFileSync(join(w.home, "tailnet.json"), "utf8")) as Record<string, unknown>;
}

test("on, off and on again in one running server, keeping the file's other fields and making the same value a no-op", async () => {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home);
  const store = openStore({ path: join(home, "store.sqlite") });
  const { token } = createClientToken(store, { client: "desktop" });
  store.close();
  const original: TailscaleSettings & { readonly controlUrl: string } = {
    enabled: false,
    hostname: "operad-serve",
    controlUrl: "https://headscale.example",
    allowUsers: ["other@example.com"],
  };
  writeFileSync(join(home, "tailnet.json"), JSON.stringify(original));
  const binding = new FakeBinding();
  const serve = await startServe({
    home,
    port: 0,
    log: () => undefined,
    tailnet: { binding, machine: "mac-mini", clock: () => 1_000 },
  });
  running.push(serve);
  const w: World = {
    home,
    binding,
    logs: [],
    serve,
    token,
    origin: serve.origins[0] ?? "",
    proxy: () => "",
  };

  expect((await readTailnet(w)).body).toEqual({ enabled: false, state: "stopped" });
  expect(binding.options).toHaveLength(0);

  const on = await setTailnet(w, { enabled: true });
  expect(on).toEqual({
    status: 200,
    body: {
      enabled: true,
      state: "running",
      hostname: "operad-serve",
      address: "100.64.0.7",
    },
  });
  expect(on.body).not.toHaveProperty("loginUrl");
  expect(binding.options).toHaveLength(1);
  expect(binding.options[0]?.hostname).toBe("operad-serve");
  expect(tailnetFile(w)).toEqual({ ...original, enabled: true });
  expect((await readTailnet(w)).body).toMatchObject({
    enabled: true,
    state: "running",
    hostname: "operad-serve",
    address: "100.64.0.7",
  });

  const beforeSame = statSync(join(w.home, "tailnet.json")).ino;
  await setTailnet(w, { enabled: true });
  expect(statSync(join(w.home, "tailnet.json")).ino).toBe(beforeSame);
  expect(binding.options).toHaveLength(1);
  expect(binding.node.closeCount).toBe(0);

  const off = await setTailnet(w, { enabled: false });
  expect(off).toEqual({ status: 200, body: { enabled: false, state: "stopped" } });
  expect(binding.node.closeCount).toBe(1);
  expect(tailnetFile(w)).toEqual({ ...original, enabled: false });
  expect(binding.node.serveConfigs.at(-1)).toEqual({});

  const beforeSameOff = statSync(join(w.home, "tailnet.json")).ino;
  await setTailnet(w, { enabled: false });
  expect(statSync(join(w.home, "tailnet.json")).ino).toBe(beforeSameOff);
  expect(binding.node.closeCount).toBe(1);

  const again = await setTailnet(w, { enabled: true });
  expect(again.body).toMatchObject({ enabled: true, state: "running" });
  expect(binding.options).toHaveLength(2);
  expect(binding.node.closeCount).toBe(1);
});

test("writing tailnet.json replaces it whole, so a reader keeps the old file", async () => {
  const w = await world();
  writeFileSync(join(w.home, "tailnet.json"), JSON.stringify({ enabled: false, hostname: "operad-serve" }));
  const file = join(w.home, "tailnet.json");
  const open = openSync(file, "r");
  try {
    const before = Buffer.alloc(256);
    const beforeRead = readSync(open, before, 0, before.length, 0);
    await setTailnet(w, { enabled: true });
    const after = Buffer.alloc(256);
    const afterRead = readSync(open, after, 0, after.length, 0);
    expect(after.subarray(0, afterRead).toString("utf8")).toBe(
      before.subarray(0, beforeRead).toString("utf8"),
    );
    expect(tailnetFile(w).enabled).toBe(true);
  } finally {
    closeSync(open);
  }
});

test("the switch follows the running node and not only tailnet.json", async () => {
  const binding = new FakeBinding();
  const w = await world({
    binding,
    tailnet: {
      watchOptions: {
        watch: () => () => undefined,
        repeat: () => () => undefined,
      },
    },
  });
  // The file already says on, but the running node is off.
  writeFileSync(join(w.home, "tailnet.json"), JSON.stringify({ enabled: true, hostname: "operad-serve" }));
  const on = await setTailnet(w, { enabled: true });
  expect(on.body).toMatchObject({ enabled: true, state: "running", hostname: "operad-serve" });
  expect(binding.options).toHaveLength(1);

  // The file now says off, but the running node is still on.
  writeFileSync(join(w.home, "tailnet.json"), JSON.stringify({ enabled: false, hostname: "operad-serve" }));
  expect((await readTailnet(w)).body).toMatchObject({ enabled: true, state: "running" });
  const off = await setTailnet(w, { enabled: false });
  expect(off.body).toEqual({ enabled: false, state: "stopped" });
  expect(binding.node.closeCount).toBe(1);
});

test("a start that fails keeps the setting on and names the reason", async () => {
  const fake = new FakeBinding();
  let attempts = 0;
  const binding: TailscaleBinding = {
    async openNode(options) {
      attempts += 1;
      if (attempts === 1) throw new Error("the node is not ready");
      return await fake.openNode(options);
    },
  };
  const w = await world({ binding });
  const answer = await setTailnet(w, { enabled: true });
  expect(answer.status).toBe(200);
  expect(answer.body).toMatchObject({ enabled: true, state: "stopped" });
  expect(String(answer.body.note)).toContain("the node did not start");
  expect(String(answer.body.note)).toContain("the node is not ready");
  expect(tailnetFile(w).enabled).toBe(true);
  expect((await readTailnet(w)).body.note).toBe(answer.body.note);
});

test("an invalid tailnet.json is refused with its own message and is not overwritten", async () => {
  const w = await world();
  const raw = JSON.stringify({ enabled: "yes" });
  writeFileSync(join(w.home, "tailnet.json"), raw);
  const read = await readTailnet(w);
  expect(String(read.body.note)).toContain("tailnet.json");
  const refused = await setTailnet(w, { enabled: true });
  expect(refused.status).toBe(409);
  expect(String(refused.body.message)).toContain("tailnet.json");
  expect(readFileSync(join(w.home, "tailnet.json"), "utf8")).toBe(raw);
  expect((w.binding as FakeBinding).options).toHaveLength(0);
});

test("the missing library says what operad doctor says", async () => {
  const w = await world({ tailnet: { library: () => undefined } });
  const read = await readTailnet(w);
  expect(read.body).toMatchObject({ enabled: false, state: "stopped" });
  expect(read.body.note).toBe(`off; ${libraryMissingMessage(process.platform)}`);
});

test("a login that waits does not hold the answer", async () => {
  const binding = new FakeBinding();
  binding.node.currentStatus = { backend: "NeedsLogin" };
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  binding.node.loginInteractive = async () => {
    started.resolve();
    await release.promise;
    binding.node.currentStatus = {
      ...binding.node.currentStatus,
      backend: "NeedsLogin",
      authUrl: "https://login.example.test/a",
    };
  };
  const w = await world({ binding });
  const answer = await setTailnet(w, { enabled: true });
  await started.promise;
  expect(answer).toEqual({ status: 200, body: { enabled: true, state: "needs login" } });
  expect((await readTailnet(w)).body).toMatchObject({
    enabled: true,
    state: "needs login",
  });
  release.resolve();
});

async function letWaitingLoginFinish(release: () => void): Promise<void> {
  release();
  // The fake node answers in microtasks only: by the next turn of the loop what follows the login has ended.
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function waitingLogin() {
  const binding = new FakeBinding();
  binding.node.currentStatus = { backend: "NeedsLogin" };
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const url = "https://login.example.test/waited";
  binding.node.loginInteractive = async () => {
    started.resolve();
    await release.promise;
    binding.node.currentStatus = {
      ...binding.node.currentStatus,
      backend: "NeedsLogin",
      authUrl: url,
    };
  };
  return { binding, started, release, url };
}

test("a waiting login that goes on after the node turned off stays stopped", async () => {
  const waiting = waitingLogin();
  const home = await tempRoot();
  const store = testStore();
  const tailnet = await startTailnet({
    home,
    store,
    logger: { write: async (text) => text },
    binding: waiting.binding,
    machine: "mac-mini",
    clock: () => 1_000,
    target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
  });
  try {
    expect(await tailnet.setEnabled(true)).toEqual({ enabled: true, state: "needs login" });
    await waiting.started.promise;
    expect(await tailnet.setEnabled(false)).toEqual({ enabled: false, state: "stopped" });
    await letWaitingLoginFinish(() => waiting.release.resolve());
    const answer = await tailnet.status();
    expect(answer).toEqual({ enabled: false, state: "stopped" });
    expect(tailnet.runtime.data()).toMatchObject({ state: "stopped", enabled: false });
    expect(tailnet.runtime.data().authUrl).toBeUndefined();
    expect(tailnetLoginItem(store)).toBeUndefined();
    expect(JSON.stringify(answer)).not.toContain(waiting.url);
  } finally {
    waiting.release.resolve();
    await tailnet.stop();
  }
});

test("a waiting login that goes on after logging out stays off with no login item", async () => {
  const waiting = waitingLogin();
  const home = await tempRoot();
  const store = testStore();
  const tailnet = await startTailnet({
    home,
    store,
    logger: { write: async (text) => text },
    binding: waiting.binding,
    machine: "mac-mini",
    clock: () => 1_000,
    target: async () => ({ target: { host: "127.0.0.1", port: 8765 } }),
  });
  try {
    expect(await tailnet.setEnabled(true)).toEqual({ enabled: true, state: "needs login" });
    await waiting.started.promise;
    expect(await tailnet.logOut()).toEqual({ enabled: false, state: "stopped" });
    await letWaitingLoginFinish(() => waiting.release.resolve());
    const answer = await tailnet.status();
    expect(answer).toEqual({ enabled: false, state: "stopped" });
    expect(tailnet.runtime.data()).toMatchObject({ state: "stopped", enabled: false });
    expect(tailnet.runtime.data().authUrl).toBeUndefined();
    expect(tailnetLoginItem(store)).toBeUndefined();
    expect(JSON.stringify(answer)).not.toContain(waiting.url);
  } finally {
    waiting.release.resolve();
    await tailnet.stop();
  }
});

test("two calls at once end in the state of the last", async () => {
  const binding = new FakeBinding();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const openNode = binding.openNode.bind(binding);
  binding.openNode = async (options) => {
    entered.resolve();
    await release.promise;
    return await openNode(options);
  };
  const w = await world({ binding });
  const first = setTailnet(w, { enabled: true });
  await entered.promise;
  const second = setTailnet(w, { enabled: false });
  release.resolve();
  const [one, two] = await Promise.all([first, second]);
  expect(one.status).toBe(200);
  expect(two.status).toBe(200);
  expect(two.body).toEqual({ enabled: false, state: "stopped" });
  expect(tailnetFile(w).enabled).toBe(false);
  expect(binding.node.closeCount).toBe(1);
});

test("a task and a local stream go on while the node stops, and the node's own stream closes", async () => {
  const binding = new FakeBinding();
  binding.node.whoisAnswers.set("100.64.0.7", { userId: 7, loginName: "owner@example.com" });
  const w = await world({ binding, project: true });
  const project = w.serve.runner.served[0]?.projects;
  if (project === undefined) throw new Error("the project is served");
  const agent = Object.keys(w.serve.runner.currentAgentsSettings().agents)[0] ?? "claude";
  w.serve.chats.open({ id: "project-alpha", agent, folder: project.projectPath });
  await setTailnet(w, { enabled: true });
  const task = w.serve.tasks.open({
    owner: { type: "bot", id: "helper" },
    opener: { type: "session", id: "lead" },
    message: "keep working",
    rules: {},
  });
  const beforeState = task.state;

  const local = await fetch(`${w.origin}/v1/chats/project-alpha/events`, {
    headers: { authorization: `Bearer ${w.token}` },
  });
  expect(local.status).toBe(200);
  const localReader = local.body?.getReader();
  if (localReader === undefined) throw new Error("the local stream has a body");

  const viaNode = await fetch(`${w.proxy()}/v1/chats/project-alpha/events`, {
    headers: {
      authorization: `Bearer ${w.token}`,
      "tailscale-user-login": "owner@example.com",
      "x-forwarded-for": "100.64.0.7",
    },
  });
  expect(viaNode.status).toBe(200);
  const nodeReader = viaNode.body?.getReader();
  if (nodeReader === undefined) throw new Error("the node stream has a body");

  const off = await setTailnet(w, { enabled: false });
  expect(off.body).toEqual({ enabled: false, state: "stopped" });

  try {
    for (;;) {
      const chunk = await nodeReader.read();
      if (chunk.done) break;
    }
  } catch {
    // The proxy stopped its side of the connection.
  }
  expect(w.serve.tasks.get(task.id)?.state).toBe(beforeState);
  await w.serve.chats.post("project-alpha", { text: "still here" });
  const decoder = new TextDecoder();
  let seen = "";
  while (!seen.includes("still here")) {
    const chunk = await localReader.read();
    if (chunk.done) break;
    seen += decoder.decode(chunk.value, { stream: true });
  }
  expect(seen).toContain("still here");
  await localReader.cancel();
});

test("turning the node off removes the inbox's login item", async () => {
  const binding = new FakeBinding();
  binding.node.currentStatus = {
    ...binding.node.currentStatus,
    backend: "NeedsLogin",
    authUrl: "https://login.example.test/a",
  };
  const w = await world({ binding });
  const on = await setTailnet(w, { enabled: true });
  expect(on.body).toEqual({ enabled: true, state: "needs login" });
  expect((await readTailnet(w)).body.loginUrl).toBe("https://login.example.test/a");
  const before = await api(w, "GET", "/v1/inbox");
  expect((before.body.items as Record<string, unknown>[]).some((item) => item.kind === "login")).toBe(true);

  const off = await setTailnet(w, { enabled: false });
  expect(off.body).toEqual({ enabled: false, state: "stopped" });
  expect((await readTailnet(w)).body).not.toHaveProperty("loginUrl");
  const after = await api(w, "GET", "/v1/inbox");
  expect((after.body.items as Record<string, unknown>[]).some((item) => item.kind === "login")).toBe(false);
});

test("a change through the tailnet is refused while reading is allowed, and a forged header is not the node", async () => {
  const binding = new FakeBinding();
  binding.node.whoisAnswers.set("100.64.0.7", { userId: 7, loginName: "owner@example.com" });
  const w = await world({ binding });
  await setTailnet(w, { enabled: true });
  const headers = {
    "tailscale-user-login": "owner@example.com",
    "x-forwarded-for": "100.64.0.7",
  };

  const read = await fetch(`${w.proxy()}/v1/settings/tailnet`, {
    headers: { ...headers, authorization: `Bearer ${w.token}` },
  });
  expect(read.status).toBe(200);
  expect(await read.json()).toMatchObject({ enabled: true, state: "running" });

  const refused = await fetch(`${w.proxy()}/v1/settings/tailnet`, {
    method: "PUT",
    headers: { ...headers, authorization: `Bearer ${w.token}`, "content-type": "application/json" },
    body: JSON.stringify({ enabled: false }),
  });
  expect(refused.status).toBe(403);
  expect(await refused.json()).toEqual({ message: "Tailnet changes can only be made on the local network." });
  expect(TAILNET_CHANGE_REFUSAL).toBe("Tailnet changes can only be made on the local network.");
  expect(tailnetFile(w).enabled).toBe(true);
  expect(binding.node.closeCount).toBe(0);

  const refusedOut = await fetch(`${w.proxy()}/v1/settings/tailnet/log-out`, {
    method: "POST",
    headers: { ...headers, authorization: `Bearer ${w.token}` },
  });
  expect(refusedOut.status).toBe(403);
  expect(await refusedOut.json()).toEqual({ message: TAILNET_CHANGE_REFUSAL });
  expect(binding.node.logoutCount).toBe(0);

  const forged = await api(
    w,
    "PUT",
    "/v1/settings/tailnet",
    { enabled: false },
    {
      ...headers,
      "x-operad-tailnet-request": "not-the-secret",
    },
  );
  expect(forged.status).toBe(200);
  expect(forged.body).toEqual({ enabled: false, state: "stopped" });
});

test("a change over the home network's address stays allowed", async () => {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home);
  writeFileSync(join(home, "listen.json"), JSON.stringify({ addresses: ["192.168.1.20"] }));
  const store = openStore({ path: join(home, "store.sqlite") });
  const { token } = createClientToken(store, { client: "desktop" });
  store.close();
  const injected = injectableListen();
  const binding = new FakeBinding();
  const serve = await startServe({
    home,
    port: 0,
    log: () => undefined,
    interfaces: { en0: [{ address: "192.168.1.20" }] },
    listen: injected.listen,
    tailnet: { binding, machine: "mac-mini", clock: () => 1_000 },
  });
  running.push(serve);
  const port = Number(new URL(serve.origins[0] ?? "").port);
  const response = await fetch(`http://127.0.0.1:${port}/v1/settings/tailnet`, {
    method: "PUT",
    headers: {
      host: `192.168.1.20:${port}`,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ enabled: true }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ enabled: true, state: "running" });
});

test("logging out forgets the node, turns it off and keeps the file's other fields", async () => {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home);
  const store = openStore({ path: join(home, "store.sqlite") });
  const { token } = createClientToken(store, { client: "desktop" });
  store.close();
  writeFileSync(
    join(home, "tailnet.json"),
    JSON.stringify({ enabled: true, hostname: "operad-serve", allowUsers: ["other@example.com"] }),
  );
  const binding = new FakeBinding();
  const serve = await startServe({
    home,
    port: 0,
    log: () => undefined,
    tailnet: { binding, machine: "mac-mini", clock: () => 1_000 },
  });
  running.push(serve);
  const w: World = {
    home,
    binding,
    logs: [],
    serve,
    token,
    origin: serve.origins[0] ?? "",
    proxy: () => "",
  };
  mkdirSync(join(home, "tailnet"), { recursive: true });
  writeFileSync(join(home, "tailnet", "tailscaled.state"), "node");

  const answer = await logOut(w);
  expect(answer).toEqual({ status: 200, body: { enabled: false, state: "stopped" } });
  expect(binding.node.logoutCount).toBe(1);
  expect(binding.node.closeCount).toBe(1);
  expect(existsSync(join(home, "tailnet"))).toBe(false);
  expect(tailnetFile(w)).toEqual({
    enabled: false,
    hostname: "operad-serve",
    allowUsers: ["other@example.com"],
  });
});

test("a failed logout keeps the state and does not turn the setting off", async () => {
  const binding = new FakeBinding();
  binding.node.logoutFailures = 1;
  const w = await world({ binding });
  await setTailnet(w, { enabled: true });
  mkdirSync(join(w.home, "tailnet"), { recursive: true });
  writeFileSync(join(w.home, "tailnet", "tailscaled.state"), "node");
  const answer = await logOut(w);
  expect(answer.status).toBe(409);
  expect(String(answer.body.message)).toContain("state was kept");
  expect(tailnetFile(w).enabled).toBe(true);
  expect(existsSync(join(w.home, "tailnet", "tailscaled.state"))).toBe(true);
  rmSync(join(w.home, "tailnet-control.json"), { force: true });
});

test("the login URL and the node's key never reach a log or an error line", async () => {
  const secretUrl = "https://login.example.test/secret-token";
  const authKey = "tskey-secret-do-not-log";
  const binding = new FakeBinding();
  binding.node.currentStatus = {
    ...binding.node.currentStatus,
    backend: "NeedsLogin",
    authUrl: secretUrl,
  };
  binding.node.logout = async () => {
    throw new Error(`logout failed at ${secretUrl} with ${authKey}`);
  };
  const w = await world({
    binding,
    tailnet: { readAuthKey: async () => authKey },
  });
  await setTailnet(w, { enabled: true });
  expect((await readTailnet(w)).body.loginUrl).toBe(secretUrl);
  const inbox = await api(w, "GET", "/v1/inbox");
  expect(JSON.stringify(inbox.body)).toContain(secretUrl);
  const failed = await logOut(w);
  expect(failed.status).toBe(409);
  expect(JSON.stringify(failed.body)).not.toContain(secretUrl);
  expect(JSON.stringify(failed.body)).not.toContain(authKey);
  expect(JSON.stringify(failed.body)).not.toContain("[redacted]");
  const all = w.logs.join("\n");
  expect(all).not.toContain(secretUrl);
  expect(all).not.toContain(authKey);
  expect(all).not.toContain("[redacted]");
});
