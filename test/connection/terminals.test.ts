import { afterAll, describe, expect, test } from "bun:test";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { OperadApiError, readEvents, type TerminalEvent as ApiTerminalEvent } from "../../desktop/src/api/operad-api.ts";
import { API, schemaProblem } from "../../src/connection/api.ts";
import {
  ENDED_KEPT_MS,
  MAX_TERMINALS,
  TERMINAL_BODY_BYTES,
  Terminals,
  isLocalRequest,
  type StartProcess,
  type TerminalEvent,
  type TerminalProcess,
} from "../../src/connection/index.ts";
import { createClientToken, renameClientToken, revokeClientToken } from "../../src/index.ts";
import { terminalEventStream } from "../../src/connection/terminals.ts";
import type { Clock, Exit } from "../../src/platform/index.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";
import { httpFixture, raw, type HttpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

/** A terminal's process that echoes what is typed, and exits when told. */
interface FakeProcess extends TerminalProcess {
  readonly started: StartProcess;
  readonly typed: string[];
  readonly sizes: [number, number][];
  print(text: string): void;
  exit(code: number): void;
  hangUps: number;
  /** Resolves at the first hang-up. */
  readonly hungUp: Promise<void>;
}

function fakeStart(): { start: (input: StartProcess) => TerminalProcess; made: FakeProcess[] } {
  const made: FakeProcess[] = [];
  const start = (input: StartProcess): TerminalProcess => {
    const ended = Promise.withResolvers<Exit>();
    const hungUp = Promise.withResolvers<void>();
    const encoder = new TextEncoder();
    const process: FakeProcess = {
      started: input,
      typed: [],
      sizes: [],
      hangUps: 0,
      hungUp: hungUp.promise,
      exited: ended.promise,
      write(data) {
        process.typed.push(data);
        input.onData(encoder.encode(`echo:${data}`));
      },
      resize(cols, rows) {
        process.sizes.push([cols, rows]);
      },
      async hangUp() {
        process.hangUps += 1;
        hungUp.resolve();
        ended.resolve({ code: 129, signal: "SIGHUP" });
      },
      print(text) {
        input.onData(encoder.encode(text));
      },
      exit(code) {
        ended.resolve({ code, signal: null });
      },
    };
    made.push(process);
    return process;
  };
  return { start, made };
}

async function terminalsWithFake(keep?: number, clock?: Clock) {
  const home = await tempRoot();
  const fake = fakeStart();
  const terminals = new Terminals({
    projectFolder: (id) => (id === "alpha" ? home : undefined),
    home,
    shell: "/bin/zsh",
    start: fake.start,
    env: { HOME: "/Users/me", PATH: "/usr/bin:/bin", LC_ALL: "en_US.UTF-8", OPERAD_SERVER_SECRET: "s3cret", TERM: "dumb" },
    now: () => 42,
    ...(keep === undefined ? {} : { keep }),
    ...(clock === undefined ? {} : { clock }),
  });
  return { home, terminals, fake };
}

function process(t: { fake: { made: FakeProcess[] } }, index = 0): FakeProcess {
  const made = t.fake.made[index];
  if (made === undefined) throw new Error(`no process ${index}`);
  return made;
}

/** A raw terminal request with the fixture's token and extra headers. */
function terminalRequest(f: HttpFixture, headers: Record<string, string>, body = JSON.stringify({ cols: 80, rows: 24 })): Promise<Response> {
  return fetch(`${f.server.origin}/v1/terminals`, {
    method: "POST",
    headers: { authorization: `Bearer ${f.token}`, "content-type": "application/json", ...headers },
    body,
  });
}

async function refusal(response: Response): Promise<{ status: number; message: string }> {
  return { status: response.status, message: ((await response.json()) as { message: string }).message };
}

describe("terminals", () => {
  test("start the login shell, or a command through it, in a project's folder or the home", async () => {
    const t = await terminalsWithFake();
    const shell = t.terminals.start({ cols: 80, rows: 24 });
    expect(shell).toEqual({ id: "terminal-1", folder: t.home, command: "", cols: 80, rows: 24, state: "running", startedAt: 42 });
    expect(t.fake.made[0]?.started.argv).toEqual(["/bin/zsh", "-il"]);
    const command = t.terminals.start({ project: "alpha", command: " bun test ", cols: 100, rows: 30 });
    expect(command.project).toBe("alpha");
    expect(t.fake.made[1]?.started.argv).toEqual(["/bin/zsh", "-ilc", "bun test"]);
    expect(t.fake.made[1]?.started.cwd).toBe(t.home);
    expect(t.terminals.list().map((item) => item.id)).toEqual(["terminal-1", "terminal-2"]);
    expect(() => t.terminals.start({ project: "nope", cols: 80, rows: 24 })).toThrow('there is no project "nope"');
    expect(() => t.terminals.start({ cols: 0, rows: 24 })).toThrow("cols must be a whole number from 1 to 1000");
  });

  test("a follower gets the kept output, then what is typed and printed, then the exit", async () => {
    const t = await terminalsWithFake(8);
    const { id } = t.terminals.start({ cols: 80, rows: 24 });
    const process = t.fake.made[0];
    if (process === undefined) throw new Error("no process");
    process.print("first line; ");
    process.print("ready$ ");
    const events: TerminalEvent[] = [];
    const exited = Promise.withResolvers<void>();
    const stop = t.terminals.follow(id, (event) => {
      events.push(event);
      if (event.type === "exit") exited.resolve();
    });
    // Only the last 8 characters are kept.
    expect(events).toEqual([{ type: "output", data: " ready$ " }]);
    t.terminals.input(id, "ls\r");
    expect(process.typed).toEqual(["ls\r"]);
    expect(events.at(-1)).toEqual({ type: "output", data: "echo:ls\r" });
    t.terminals.resize(id, 120, 40);
    expect(process.sizes).toEqual([[120, 40]]);
    process.exit(3);
    await exited.promise;
    expect(events.at(-1)).toEqual({ type: "exit", exitCode: 3 });
    // Its end was read: it leaves the list.
    expect(t.terminals.list()).toEqual([]);
    expect(() => t.terminals.input(id, "x")).toThrow(`there is no terminal "${id}"`);
    stop();
  });

  test("an ended terminal nobody followed stays an hour on the clock, then leaves the list", async () => {
    const clock = manualClock();
    const t = await terminalsWithFake(undefined, clock);
    const { id } = t.terminals.start({ cols: 80, rows: 24 });
    process(t).exit(3);
    await process(t).exited;
    // The end is noted after the exit settles.
    await Promise.resolve();
    expect(t.terminals.list()[0]).toMatchObject({ state: "ended", exitCode: 3, endedAt: 42 });
    expect(() => t.terminals.input(id, "x")).toThrow("the terminal has ended");
    clock.advance(ENDED_KEPT_MS - 1);
    expect(t.terminals.list().map((item) => item.id)).toEqual([id]);
    clock.advance(1);
    expect(t.terminals.list()).toEqual([]);
  });

  test("a client that follows an ended terminal reads its end, and the terminal leaves the list", async () => {
    const t = await terminalsWithFake(undefined, manualClock());
    const { id } = t.terminals.start({ cols: 80, rows: 24 });
    process(t).print("bye");
    process(t).exit(0);
    await process(t).exited;
    await Promise.resolve();
    const events: TerminalEvent[] = [];
    t.terminals.follow(id, (event) => events.push(event));
    expect(events).toEqual([{ type: "output", data: "bye" }, { type: "exit", exitCode: 0 }]);
    expect(t.terminals.list()).toEqual([]);
  });

  test(`at most ${MAX_TERMINALS} terminals are kept at once`, async () => {
    const t = await terminalsWithFake();
    for (let index = 0; index < MAX_TERMINALS; index += 1) t.terminals.start({ cols: 80, rows: 24 });
    expect(() => t.terminals.start({ cols: 80, rows: 24 })).toThrow("at most 8 terminals are kept at once: close one first");
    await t.terminals.close("terminal-1");
    expect(t.terminals.start({ cols: 80, rows: 24 }).id).toBe("terminal-9");
  });

  test("the shell starts with only the listed variables of the server's environment", async () => {
    const t = await terminalsWithFake();
    t.terminals.start({ cols: 80, rows: 24 });
    expect(process(t).started.env).toEqual({
      HOME: "/Users/me",
      PATH: "/usr/bin:/bin",
      LC_ALL: "en_US.UTF-8",
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
    });
  });

  test("stop hangs up every terminal", async () => {
    const t = await terminalsWithFake();
    t.terminals.start({ cols: 80, rows: 24 });
    t.terminals.start({ cols: 80, rows: 24 });
    await t.terminals.stop();
    expect(t.fake.made.map((made) => made.hangUps)).toEqual([1, 1]);
    expect(t.terminals.list()).toEqual([]);
  });

  test("close hangs up the command and takes the terminal off the list", async () => {
    const t = await terminalsWithFake();
    const { id } = t.terminals.start({ cols: 80, rows: 24 });
    await t.terminals.close(id);
    expect(t.fake.made[0]?.hangUps).toBe(1);
    expect(t.terminals.list()).toEqual([]);
    expect(() => t.terminals.input(id, "x")).toThrow(`there is no terminal "${id}"`);
  });

  test("only a request straight from this machine is local", () => {
    const request = (url: string, headers: Record<string, string> = {}): Request => new Request(url, { headers });
    expect(isLocalRequest("127.0.0.1", request("http://127.0.0.1:8766/v1/terminals"))).toBe(true);
    expect(isLocalRequest("::1", request("http://localhost:8766/v1/terminals"))).toBe(true);
    expect(isLocalRequest("100.64.0.2", request("http://127.0.0.1:8766/v1/terminals"))).toBe(false);
    expect(isLocalRequest(undefined, request("http://127.0.0.1:8766/v1/terminals"))).toBe(false);
    // The tailnet proxy forwards over loopback with X-Forwarded-For.
    expect(isLocalRequest("127.0.0.1", request("http://127.0.0.1:8766/v1/terminals", { "x-forwarded-for": "tailscale" }))).toBe(false);
    expect(isLocalRequest("127.0.0.1", request("http://studio.example:8766/v1/terminals"))).toBe(false);
    expect(isLocalRequest("127.0.0.1", request("http://127.0.0.1:8766/v1/terminals", { forwarded: "for=100.64.0.9" }))).toBe(false);
    expect(isLocalRequest("127.0.0.1", request("http://127.0.0.1:8766/v1/terminals", { "x-real-ip": "100.64.0.9" }))).toBe(false);
  });
});

describe("the terminals over HTTP", () => {
  test("start, type, read the output stream and close, with the generated client", async () => {
    const t = await terminalsWithFake();
    const f = await httpFixture({ terminals: t.terminals });
    const started = await f.api.startTerminal({ project: "alpha", cols: 80, rows: 24 });
    expect(started.project).toBe("alpha");
    t.fake.made[0]?.print("$ ");
    const abort = new AbortController();
    const events = readEvents<ApiTerminalEvent>(await f.api.terminalEvents(started.id, abort.signal));
    const next = async (): Promise<ApiTerminalEvent | undefined> => {
      const result = await events.next();
      if (result.done === true) return undefined;
      expect(schemaProblem(API, { $ref: "#/components/schemas/TerminalEvent" }, result.value.data, "the event")).toBeUndefined();
      return result.value.data;
    };
    expect(await next()).toEqual({ type: "output", data: "$ " });
    await f.api.terminalInput(started.id, { data: "pwd\r" });
    expect(await next()).toEqual({ type: "output", data: "echo:pwd\r" });
    expect((await f.api.resizeTerminal(started.id, { cols: 90, rows: 20 })).cols).toBe(90);
    expect((await f.api.listTerminals()).terminals.map((item) => item.id)).toEqual([started.id]);
    await f.api.closeTerminal(started.id);
    // The hang-up ends the command: the stream says so and ends.
    expect(await next()).toEqual({ type: "exit", exitCode: 129 });
    expect(await next()).toBeUndefined();
    expect((await f.api.listTerminals()).terminals).toEqual([]);
    const missing = await f.api.terminalEvents(started.id).catch((error: unknown) => error);
    expect(missing instanceof OperadApiError ? missing.status : missing).toBe(404);
    await f.stop();
  });

  test("a request a proxy forwarded is refused, and nothing it sends reaches a terminal", async () => {
    const t = await terminalsWithFake();
    const f = await httpFixture({ terminals: t.terminals });
    const forwarded = await fetch(`${f.server.origin}/v1/terminals`, {
      method: "POST",
      headers: { authorization: `Bearer ${f.token}`, "content-type": "application/json", "x-forwarded-for": "100.64.0.9" },
      body: JSON.stringify({ cols: 80, rows: 24 }),
    });
    expect(forwarded.status).toBe(403);
    expect(((await forwarded.json()) as { message: string }).message).toBe(
      "terminals work only from the computer the server runs on",
    );
    expect(t.fake.made).toEqual([]);
    // From this machine the same request starts one.
    expect((await raw(f, "POST", "/v1/terminals", f.token, JSON.stringify({ cols: 80, rows: 24 }))).status).toBe(201);
    await t.terminals.stop();
    await f.stop();
  });

  test("a request with a foreign Host, or a Forwarded or X-Real-IP header, is refused though its token is good", async () => {
    const t = await terminalsWithFake();
    const f = await httpFixture({ terminals: t.terminals });
    const refused = { status: 403, message: "terminals work only from the computer the server runs on" };
    expect(await refusal(await terminalRequest(f, { host: "evil.example" }))).toEqual(refused);
    expect(await refusal(await terminalRequest(f, { forwarded: "for=100.64.0.9" }))).toEqual(refused);
    expect(await refusal(await terminalRequest(f, { "x-real-ip": "100.64.0.9" }))).toEqual(refused);
    expect(t.fake.made).toEqual([]);
    await f.stop();
  });

  test("an input past its length and a body past the limit are refused in one line", async () => {
    const t = await terminalsWithFake();
    const f = await httpFixture({ terminals: t.terminals });
    const { id } = await f.api.startTerminal({ cols: 80, rows: 24 });
    const input = (body: string | ReadableStream<Uint8Array>, headers: Record<string, string> = {}): Promise<Response> =>
      fetch(`${f.server.origin}/v1/terminals/${id}/input`, {
        method: "POST",
        headers: { authorization: `Bearer ${f.token}`, "content-type": "application/json", ...headers },
        body,
      });
    expect(await refusal(await input(JSON.stringify({ data: "x".repeat(64 * 1024 + 1) })))).toEqual({
      status: 400,
      message: '"data" must have at most 65536 characters',
    });
    const tooLarge = { status: 413, message: `the body is larger than ${TERMINAL_BODY_BYTES} bytes` };
    // Said by its length before anything is read.
    expect(await refusal(await input(JSON.stringify({ data: "x".repeat(TERMINAL_BODY_BYTES) })))).toEqual(tooLarge);
    // The declared length alone refuses the body without reading it: no body is sent.
    const declared = await new Promise<{ readonly status: number; readonly text: string }>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: "127.0.0.1",
          port: Number(new URL(f.server.origin).port),
          path: `/v1/terminals/${id}/input`,
          method: "POST",
          headers: {
            authorization: `Bearer ${f.token}`,
            "content-type": "application/json",
            "content-length": String(TERMINAL_BODY_BYTES + 1),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.once("end", () => {
            req.destroy();
            resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") });
          });
        },
      );
      req.once("error", reject);
      req.setTimeout(2_000, () => req.destroy(new Error("the server waited for the body")));
      req.flushHeaders();
    });
    expect(declared.status).toBe(413);
    expect(JSON.parse(declared.text)).toEqual({ message: `the body is larger than ${TERMINAL_BODY_BYTES} bytes` });
    // Sent in pieces with no length: refused once what was read passes the limit.
    const piece = new TextEncoder().encode("x".repeat(64 * 1024));
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        if (sent > 64) controller.close();
        else controller.enqueue(piece);
      },
    });
    expect(await refusal(await input(endless))).toEqual(tooLarge);
    expect(process(t).typed).toEqual([]);
    await t.terminals.stop();
    await f.stop();
  });

  test("a start past the most terminals is refused in one line", async () => {
    const t = await terminalsWithFake();
    const f = await httpFixture({ terminals: t.terminals });
    for (let index = 0; index < MAX_TERMINALS; index += 1) await f.api.startTerminal({ cols: 80, rows: 24 });
    expect(await refusal(await terminalRequest(f, {}))).toEqual({
      status: 409,
      message: "at most 8 terminals are kept at once: close one first",
    });
    await t.terminals.stop();
    await f.stop();
  });

  test("revoking an app's token hangs up the terminals it started, and only those", async () => {
    const t = await terminalsWithFake();
    const f = await httpFixture({ terminals: t.terminals });
    const phone = createClientToken(f.store, { client: "phone" }).token;
    await f.api.startTerminal({ cols: 80, rows: 24 });
    await f.client(phone).startTerminal({ cols: 80, rows: 24 });
    revokeClientToken(f.store, "desktop");
    await process(t, 0).hungUp;
    expect(t.terminals.list().map((item) => item.id)).toEqual(["terminal-2"]);
    expect(process(t, 1).hangUps).toBe(0);
    await t.terminals.stop();
    await f.stop();
  });

  test("a terminal's stream closes when its token is revoked", async () => {
    const t = await terminalsWithFake();
    const f = await httpFixture({ terminals: t.terminals });
    const phone = createClientToken(f.store, { client: "phone" }).token;
    // Started by the desktop, followed by the phone: revoking the phone ends only its stream.
    const { id } = await f.api.startTerminal({ cols: 80, rows: 24 });
    const events = readEvents<ApiTerminalEvent>(await f.client(phone).terminalEvents(id));
    revokeClientToken(f.store, "phone");
    expect((await events.next()).done).toBe(true);
    expect(process(t).hangUps).toBe(0);
    expect(t.terminals.list().map((item) => item.state)).toEqual(["running"]);
    await t.terminals.stop();
    await f.stop();
  });

  test("a terminal's stream closes on a renamed token fact", async () => {
    const t = await terminalsWithFake();
    const f = await httpFixture();
    const clock = manualClock();
    try {
      const { id } = t.terminals.start({ cols: 80, rows: 24 });
      let closed = false;
      const response = terminalEventStream({
        terminals: t.terminals,
        id,
        store: f.store,
        clock,
        authorised: () => false,
        track: () => () => {
          closed = true;
        },
      });
      const reader = response.body?.getReader();
      if (reader === undefined) throw new Error("no terminal stream body");
      await reader.read();
      renameClientToken(f.store, "desktop", "mac");
      expect(closed).toBe(true);
      clock.fireTimeouts();
      expect((await reader.read()).done).toBe(true);
      expect(clock.pending).toBe(0);
      expect(t.terminals.list().map((item) => item.state)).toEqual(["running"]);
      await reader.cancel();
      await t.terminals.stop();
    } finally {
      await f.stop();
    }
  });

  test("a server without terminals refuses the page's requests", async () => {
    const f = await httpFixture();
    const refused = await f.api.listTerminals().catch((error: unknown) => error);
    expect(refused instanceof OperadApiError ? refused.status : refused).toBe(404);
    await f.stop();
  });
});

describe("a real terminal", () => {
  test("runs its command on a pseudo terminal and passes its output on", async () => {
    const home = await tempRoot();
    const terminals = new Terminals({ projectFolder: () => undefined, home, shell: "/bin/sh" });
    const { id } = terminals.start({ command: `printf 'made in %s' "$(basename "$PWD")"`, cols: 80, rows: 24 });
    const ended = Promise.withResolvers<void>();
    let output = "";
    const stop = terminals.follow(id, (event) => {
      if (event.type === "output") output += event.data;
      else ended.resolve();
    });
    await ended.promise;
    stop();
    expect(output).toContain(`made in ${join(home).split("/").at(-1) ?? ""}`);
    await terminals.stop();
  });

  test("a variable of the server's environment outside the list does not reach the shell", async () => {
    const home = await tempRoot();
    const terminals = new Terminals({
      projectFolder: () => undefined,
      home,
      shell: "/bin/sh",
      env: { ...Bun.env, OPERAD_SERVER_SECRET: "s3cret" },
    });
    const command = 'printf "[%s|%s]" "${OPERAD_SERVER_SECRET-absent}" "${HOME-none}"';
    const { id } = terminals.start({ command, cols: 80, rows: 24 });
    const ended = Promise.withResolvers<void>();
    let output = "";
    terminals.follow(id, (event) => {
      if (event.type === "output") output += event.data;
      else ended.resolve();
    });
    await ended.promise;
    expect(output).toContain(`[absent|${Bun.env.HOME ?? "none"}]`);
    await terminals.stop();
  });
});
