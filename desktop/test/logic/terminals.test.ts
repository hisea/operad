import { describe, expect, test } from "bun:test";
import type { Terminal, TerminalEvent } from "../../src/api/operad-api";
import { KEPT_OUTPUT, shownOf, terminalName, Terminals, type TerminalScreen } from "../../src/logic/terminals";
import { fakeClient, fakeStream, type FakeStream } from "../fake";

function terminal(overrides: Partial<Terminal> = {}): Terminal {
  return { id: "terminal-1", folder: "/Users/me", command: "", cols: 80, rows: 24, state: "running", startedAt: 1, ...overrides };
}

/** A screen that records what it shows, and resolves when it shows `text`. */
function screen() {
  let shown = "";
  const waits: { readonly text: string; readonly resolve: () => void }[] = [];
  const made: TerminalScreen & { shown(): string; shows(text: string): Promise<void> } = {
    reset: () => (shown = ""),
    write: (data) => {
      shown += data;
      for (const wait of waits.filter((item) => shown.includes(item.text))) wait.resolve();
    },
    shown: () => shown,
    shows: (text) => (shown.includes(text) ? Promise.resolve() : new Promise((resolve) => waits.push({ text, resolve }))),
  };
  return made;
}

/** Resolves on the next change the page is told of that makes `check` true. */
function changes() {
  let count = 0;
  const waits: { readonly check: () => boolean; readonly resolve: () => void }[] = [];
  return {
    count: (): number => count,
    changed: (): void => {
      count += 1;
      for (const wait of waits.filter((item) => item.check())) {
        waits.splice(waits.indexOf(wait), 1);
        wait.resolve();
      }
    },
    until: (check: () => boolean): Promise<void> => (check() ? Promise.resolve() : new Promise((resolve) => waits.push({ check, resolve }))),
  };
}

test("a terminal of pi's login is named by the short command", () => {
  const command = "/a/bun /a/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js auth login xai";
  const terminal = { id: "x", folder: "/a", command, cols: 80, rows: 24, state: "running" as const, startedAt: 1 };
  expect(terminalName(terminal)).toBe("pi auth login xai · Home folder");
});

describe("the Terminal page's state", () => {
  test("shows the output from the server's stream and sends what is typed, in order", async () => {
    const stream = fakeStream<TerminalEvent>();
    const sent: string[] = [];
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => (release = resolve));
    const both = Promise.withResolvers<void>();
    const fake = fakeClient({
      listTerminals: async () => ({ terminals: [terminal({ command: "bun test", project: "web" })] }),
      terminalEvents: async () => stream.response,
      terminalInput: async (_id, body) => {
        // The first input is slow: the second must still go after it.
        if (body.data === "ls\r") await slow;
        sent.push(body.data);
        if (sent.length === 2) both.resolve();
        return terminal();
      },
    });
    const page = changes();
    const terminals = new Terminals(fake.client, page.changed);
    await terminals.reload();
    expect(terminals.list().map(terminalName)).toEqual(["bun test · web"]);
    const shown = screen();
    const first = terminals.list()[0];
    if (first === undefined) throw new Error("no terminal");
    terminals.attach(first, shown);
    expect((await fake.next("terminalEvents")).args[0]).toBe("terminal-1");
    stream.push({ type: "output", data: "$ " });
    stream.push({ type: "output", data: "hello\r\n" });
    await shown.shows("hello");
    expect(shown.shown()).toBe("$ hello\r\n");
    terminals.type("terminal-1", "ls\r");
    terminals.type("terminal-1", "pwd\r");
    // The second is not sent while the first is unanswered.
    await fake.next("terminalInput");
    expect(fake.of("terminalInput")).toHaveLength(1);
    release();
    await both.promise;
    expect(sent).toEqual(["ls\r", "pwd\r"]);
  });

  test("keeps the output while the terminal is not shown, and shows it again without a new stream", async () => {
    const stream = fakeStream<TerminalEvent>();
    const fake = fakeClient({
      listTerminals: async () => ({ terminals: [terminal()] }),
      terminalEvents: async () => stream.response,
    });
    const terminals = new Terminals(fake.client, () => undefined);
    await terminals.reload();
    const first = screen();
    const detach = terminals.attach(terminal(), first);
    stream.push({ type: "output", data: "one " });
    await first.shows("one");
    detach();
    stream.push({ type: "output", data: "two " });
    stream.push({ type: "output", data: "three" });
    // The stream goes on while nothing shows it; shown again, the kept output comes first.
    const again = screen();
    terminals.attach(terminal(), again);
    await again.shows("three");
    expect(again.shown()).toBe("one two three");
    expect(fake.of("terminalEvents")).toHaveLength(1);
  });

  test("an ended terminal keeps its tab and output, though the server dropped it, until it is closed", async () => {
    const stream = fakeStream<TerminalEvent>();
    let served: Terminal[] = [terminal()];
    const fake = fakeClient({
      listTerminals: async () => ({ terminals: served }),
      terminalEvents: async () => stream.response,
    });
    const page = changes();
    const terminals = new Terminals(fake.client, page.changed);
    await terminals.reload();
    const shown = screen();
    terminals.attach(terminal(), shown);
    stream.push({ type: "output", data: "bye\r\n" });
    // The server drops a terminal once its end was read.
    served = [];
    stream.push({ type: "exit", exitCode: 2 });
    stream.end();
    await page.until(() => terminals.list()[0]?.state === "ended");
    await terminals.reload();
    expect(terminals.list().map(terminalName)).toEqual(["Login shell · Home folder · ended (exit code 2)"]);
    // Shown again later, its output is still there; nothing more is sent to it.
    const later = screen();
    terminals.attach(terminal(), later);
    expect(later.shown()).toBe("bye\r\n");
    terminals.type("terminal-1", "ls\r");
    terminals.resize("terminal-1", { cols: 100, rows: 30 });
    await terminals.close("terminal-1");
    expect(terminals.list()).toEqual([]);
    // Nothing is left to close on the server, or to type into.
    expect(fake.of("closeTerminal")).toEqual([]);
    expect(fake.of("terminalInput")).toEqual([]);
    expect(fake.of("resizeTerminal")).toEqual([]);
    expect(fake.of("terminalEvents")).toHaveLength(1);
  });

  test("a terminal the server lists as ended is read once for its output and its end", async () => {
    const stream = fakeStream<TerminalEvent>();
    const fake = fakeClient({
      listTerminals: async () => ({ terminals: [terminal({ state: "ended", exitCode: 0 })] }),
      terminalEvents: async () => stream.response,
    });
    const page = changes();
    const terminals = new Terminals(fake.client, page.changed);
    await terminals.reload();
    const shown = screen();
    terminals.attach(terminal({ state: "ended", exitCode: 0 }), shown);
    stream.push({ type: "output", data: "done\r\n" });
    stream.push({ type: "exit", exitCode: 0 });
    stream.end();
    await shown.shows("done");
    expect(fake.of("terminalEvents")).toHaveLength(1);
  });

  test("a stream opened again clears the screen first: the server sends its kept output anew", async () => {
    const streams: FakeStream<TerminalEvent>[] = [fakeStream<TerminalEvent>(), fakeStream<TerminalEvent>()];
    let opened = 0;
    const fake = fakeClient({
      listTerminals: async () => ({ terminals: [terminal()] }),
      terminalEvents: async () => {
        const stream = streams[opened++];
        if (stream === undefined) throw new Error("no more streams");
        return stream.response;
      },
    });
    const page = changes();
    const terminals = new Terminals(fake.client, page.changed);
    await terminals.reload();
    const shown = screen();
    terminals.attach(terminal(), shown);
    streams[0]?.push({ type: "output", data: "kept" });
    await shown.shows("kept");
    // The stream ends with no exit (the server restarted): the next attach follows anew.
    const before = page.count();
    streams[0]?.end();
    await page.until(() => page.count() > before);
    terminals.attach(terminal(), shown);
    expect(fake.of("terminalEvents")).toHaveLength(2);
    expect(shown.shown()).toBe("");
    streams[1]?.push({ type: "output", data: "kept" });
    await shown.shows("kept");
    expect(shown.shown()).toBe("kept");
  });

  test("tells the server each new size once, and none that is empty", async () => {
    const fake = fakeClient({
      listTerminals: async () => ({ terminals: [terminal()] }),
      terminalEvents: async () => new Promise<Response>(() => undefined),
      resizeTerminal: async (_id, size) => terminal(size),
    });
    const terminals = new Terminals(fake.client, () => undefined);
    await terminals.reload();
    terminals.attach(terminal(), screen());
    terminals.resize("terminal-1", { cols: 80, rows: 24 });
    terminals.resize("terminal-1", { cols: 0, rows: 0 });
    terminals.resize("terminal-1", { cols: 120, rows: 40 });
    terminals.resize("terminal-1", { cols: 120, rows: 40 });
    expect(fake.of("resizeTerminal").map((call) => call.args.slice(0, 2))).toEqual([["terminal-1", { cols: 120, rows: 40 }]]);
  });

  test("starts a terminal in a project with a command, and closes a running one on the server", async () => {
    const started = terminal({ id: "terminal-2", project: "web", command: "bun test" });
    let served: Terminal[] = [];
    const fake = fakeClient({
      listTerminals: async () => ({ terminals: served }),
      startTerminal: async () => {
        served = [started];
        return started;
      },
      closeTerminal: async () => {
        served = [];
        return started;
      },
    });
    const terminals = new Terminals(fake.client, () => undefined);
    await terminals.reload();
    expect(await terminals.start({ project: "web", command: " bun test " })).toEqual(started);
    expect((await fake.next("startTerminal")).args[0]).toEqual({ cols: 80, rows: 24, project: "web", command: "bun test" });
    expect(terminals.list().map(terminalName)).toEqual(["bun test · web"]);
    await terminals.start({ project: "", command: "  " });
    expect((await fake.next("startTerminal")).args[0]).toEqual({ cols: 80, rows: 24 });
    await terminals.close("terminal-2");
    expect((await fake.next("closeTerminal")).args[0]).toBe("terminal-2");
    expect(terminals.list()).toEqual([]);
  });

  test("a refusal from the server is kept for the page to show", async () => {
    const line = "terminals work only from the computer the server runs on";
    const fake = fakeClient({
      listTerminals: async () => Promise.reject(new Error(line)),
      startTerminal: async () => Promise.reject(new Error("at most 8 terminals")),
    });
    const terminals = new Terminals(fake.client, () => undefined);
    await terminals.reload();
    expect(terminals.load()).toEqual({ state: "failed", message: line });
    expect(await terminals.start({})).toBeUndefined();
    expect(terminals.refused()).toBe("at most 8 terminals");
  });

  test("keeps as much output as the server keeps", async () => {
    const stream = fakeStream<TerminalEvent>();
    const fake = fakeClient({ listTerminals: async () => ({ terminals: [terminal()] }), terminalEvents: async () => stream.response });
    const terminals = new Terminals(fake.client, () => undefined);
    const first = screen();
    terminals.attach(terminal(), first);
    stream.push({ type: "output", data: "a".repeat(KEPT_OUTPUT) });
    stream.push({ type: "output", data: "end" });
    await first.shows("end");
    const again = screen();
    terminals.attach(terminal(), again);
    expect(again.shown().length).toBe(KEPT_OUTPUT);
    expect(again.shown().endsWith("aend")).toBe(true);
  });
});

describe("the Terminal page's parts", () => {
  test("the chosen terminal is shown while it is listed, else the first", () => {
    const list = [terminal({ id: "a" }), terminal({ id: "b" })];
    expect([shownOf(list, "b")?.id, shownOf(list, "gone")?.id, shownOf(list, undefined)?.id, shownOf([], "a")]).toEqual([
      "b",
      "a",
      "a",
      undefined,
    ]);
  });
});
