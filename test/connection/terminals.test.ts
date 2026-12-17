import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { OperadApiError, readEvents, type TerminalEvent as ApiTerminalEvent } from "../../desktop/src/api/operad-api.ts";
import { API, schemaProblem } from "../../src/connection/api.ts";
import {
  Terminals,
  isLocalRequest,
  type StartProcess,
  type TerminalEvent,
  type TerminalProcess,
} from "../../src/connection/index.ts";
import type { Exit } from "../../src/platform/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { httpFixture, raw } from "./http-support.ts";

afterAll(cleanupTempRoots);

/** A terminal's process that echoes what is typed, and exits when told. */
interface FakeProcess extends TerminalProcess {
  readonly started: StartProcess;
  readonly typed: string[];
  readonly sizes: [number, number][];
  print(text: string): void;
  exit(code: number): void;
  hangUps: number;
}

function fakeStart(): { start: (input: StartProcess) => TerminalProcess; made: FakeProcess[] } {
  const made: FakeProcess[] = [];
  const start = (input: StartProcess): TerminalProcess => {
    const ended = Promise.withResolvers<Exit>();
    const encoder = new TextEncoder();
    const process: FakeProcess = {
      started: input,
      typed: [],
      sizes: [],
      hangUps: 0,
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

async function terminalsWithFake(keep?: number) {
  const home = await tempRoot();
  const fake = fakeStart();
  const terminals = new Terminals({
    projectFolder: (id) => (id === "alpha" ? home : undefined),
    home,
    shell: "/bin/zsh",
    start: fake.start,
    now: () => 42,
    ...(keep === undefined ? {} : { keep }),
  });
  return { home, terminals, fake };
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
    expect(t.terminals.list()[0]).toMatchObject({ state: "ended", exitCode: 3, endedAt: 42, cols: 120, rows: 40 });
    expect(() => t.terminals.input(id, "x")).toThrow("the terminal has ended");
    stop();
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
    expect(terminals.list()[0]).toMatchObject({ state: "ended", exitCode: 0 });
    await terminals.stop();
  });
});
