import { afterEach, describe, expect, test } from "bun:test";
import { appears, button, cleanup, fireEvent, render, screen, text } from "./dom";
import type { Terminal, TerminalEvent } from "../../src/api/operad-api";
import { TerminalPage } from "../../src/mainview/pages/terminal";
import { forwardInput, orderedOutput, type OpenScreen, type TerminalScreen, type TerminalSize } from "../../src/mainview/terminalscreen";
import { fakeClient, fakeStream, project } from "./fake";

afterEach(() => cleanup());

function terminal(overrides: Partial<Terminal> = {}): Terminal {
  return { id: "terminal-1", folder: "/Users/me", command: "", cols: 80, rows: 24, state: "running", startedAt: 1, ...overrides };
}

/** A screen that records what it is given and lets the test type and resize its box. */
interface FakeScreen {
  readonly written: string[];
  readonly sizes: TerminalSize[];
  type(data: string): void;
  boxIs(size: TerminalSize): void;
  /** Resolves once `count` pieces of output were written. */
  writes(count: number): Promise<readonly string[]>;
  readonly disposed: Promise<void>;
}

function fakeScreens() {
  const opened: FakeScreen[] = [];
  const first = Promise.withResolvers<FakeScreen>();
  const open: OpenScreen = async () => {
    let input: (data: string) => void = () => undefined;
    let boxChange: () => void = () => undefined;
    let fits: TerminalSize | undefined = { cols: 80, rows: 24 };
    const waits: { count: number; resolve: (written: readonly string[]) => void }[] = [];
    const disposed = Promise.withResolvers<void>();
    const record: FakeScreen = {
      written: [],
      sizes: [],
      type: (data) => input(data),
      boxIs: (size) => {
        fits = size;
        boxChange();
      },
      writes: (count) =>
        record.written.length >= count
          ? Promise.resolve(record.written)
          : new Promise((resolve) => waits.push({ count, resolve })),
      disposed: disposed.promise,
    };
    opened.push(record);
    first.resolve(record);
    const made: TerminalScreen = {
      reset: () => (record.written.length = 0),
      write: (data) => {
        record.written.push(data);
        for (const wait of waits.filter((item) => record.written.length >= item.count)) wait.resolve(record.written);
      },
      fit: () => fits,
      resize: (size) => record.sizes.push(size),
      onInput: (listener) => (input = listener),
      onBoxChange: (listener) => (boxChange = listener),
      focus: () => undefined,
      dispose: () => disposed.resolve(),
    };
    return made;
  };
  return { open, opened, first: first.promise };
}

describe("the Terminal page", () => {
  test("shows the terminal's output from the server and sends what is typed", async () => {
    const stream = fakeStream<TerminalEvent>();
    const fake = fakeClient({
      listTerminals: async () => ({ terminals: [terminal({ command: "bun test", project: "web" })] }),
      listProjects: async () => ({ projects: [project()] }),
      terminalEvents: async () => stream.response,
      terminalInput: async () => terminal(),
    });
    const screens = fakeScreens();
    render(<TerminalPage client={fake.client} go={() => undefined} openScreen={screens.open} />);
    expect(await text("bun test · web")).toBeDefined();
    expect((await fake.next("terminalEvents")).args[0]).toBe("terminal-1");
    stream.push({ type: "output", data: "$ " });
    stream.push({ type: "output", data: "hello\r\n" });
    const shown = await screens.first;
    expect(await shown.writes(2)).toEqual(["$ ", "hello\r\n"]);
    shown.type("ls\r");
    shown.type("pwd\r");
    const first = await fake.next("terminalInput");
    const second = await fake.next("terminalInput");
    expect([first.args.slice(0, 2), second.args.slice(0, 2)]).toEqual([
      ["terminal-1", { data: "ls\r" }],
      ["terminal-1", { data: "pwd\r" }],
    ]);
  });

  test("follows the box's size; an ended terminal stays until it is closed, though the server dropped it", async () => {
    const stream = fakeStream<TerminalEvent>();
    let served: Terminal[] = [terminal()];
    const fake = fakeClient({
      listTerminals: async () => ({ terminals: served }),
      listProjects: async () => ({ projects: [] }),
      terminalEvents: async () => stream.response,
      resizeTerminal: async (_id, size) => terminal(size),
    });
    const screens = fakeScreens();
    render(<TerminalPage client={fake.client} go={() => undefined} openScreen={screens.open} />);
    const shown = await screens.first;
    await fake.next("terminalEvents");
    shown.boxIs({ cols: 120, rows: 40 });
    expect((await fake.next("resizeTerminal")).args.slice(0, 2)).toEqual(["terminal-1", { cols: 120, rows: 40 }]);
    expect(shown.sizes.at(-1)).toEqual({ cols: 120, rows: 40 });
    // The server drops a terminal once its end was read.
    served = [];
    stream.push({ type: "exit", exitCode: 2 });
    stream.end();
    expect(await text("Login shell · Home folder · ended (exit code 2)")).toBeDefined();
    fireEvent.click(await button("Close terminal Login shell · Home folder · ended (exit code 2)"));
    expect(await text("Nothing here")).toBeDefined();
    // Nothing is left to close on the server.
    expect(fake.of("closeTerminal")).toEqual([]);
  });

  test("starts a terminal in a project with a command, and closes one", async () => {
    const started = terminal({ id: "terminal-2", project: "web", command: "bun test" });
    const listed: Terminal[] = [];
    const fake = fakeClient({
      listTerminals: async () => ({ terminals: listed }),
      listProjects: async () => ({ projects: [project()] }),
      startTerminal: async () => started,
      terminalEvents: async () => new Promise<Response>(() => undefined),
      closeTerminal: async () => started,
    });
    const screens = fakeScreens();
    render(<TerminalPage client={fake.client} go={() => undefined} openScreen={screens.open} />);
    expect(await text("Nothing here")).toBeDefined();
    const where = await appears(() => screen.queryAllByRole("combobox", { name: "Project" })[0]);
    await appears(() => screen.queryAllByRole("option", { name: "Web site" })[0]);
    fireEvent.change(where, { target: { value: "web" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Command" }), { target: { value: " bun test " } });
    fireEvent.click(await button("New terminal"));
    expect((await fake.next("startTerminal")).args[0]).toEqual({ cols: 80, rows: 24, project: "web", command: "bun test" });
    expect(await text("bun test · web")).toBeDefined();
    fireEvent.click(await button("Close terminal bun test · web"));
    expect((await fake.next("closeTerminal")).args[0]).toBe("terminal-2");
    expect(await text("Nothing here")).toBeDefined();
    // The closed terminal's screen is given up.
    await (await screens.first).disposed;
  });

  test("a refusal from the server is shown", async () => {
    const fake = fakeClient({
      listTerminals: async () => Promise.reject(new Error("terminals work only from the computer the server runs on")),
      listProjects: async () => ({ projects: [] }),
    });
    render(<TerminalPage client={fake.client} go={() => undefined} openScreen={fakeScreens().open} />);
    expect(await text("terminals work only from the computer the server runs on")).toBeDefined();
  });
});

describe("the screen's parts from the old app", () => {
  test("input of bytes goes only while each byte is text", () => {
    const sent: string[] = [];
    let data: (value: string) => void = () => undefined;
    let binary: (value: string) => void = () => undefined;
    forwardInput({ onData: (listener) => (data = listener), onBinary: (listener) => (binary = listener) }, (value) => sent.push(value));
    data("a");
    binary("\u001b[M !!");
    binary("\u001b[M \u00ff!");
    expect(sent).toEqual(["a", "\u001b[M !!"]);
  });

  test("a reset or a resize waits for the output written before it", () => {
    const log: string[] = [];
    const parsed: (() => void)[] = [];
    const output = orderedOutput({
      write: (value, done) => {
        log.push(`write ${JSON.stringify(value)}`);
        if (done !== undefined) parsed.push(done);
      },
      reset: () => log.push("reset"),
      resize: (cols, rows) => log.push(`resize ${cols}x${rows}`),
    });
    output.write("a");
    output.resize({ cols: 10, rows: 5 });
    output.reset();
    expect(log).toEqual(['write "a"', 'write ""', 'write ""']);
    for (const done of parsed) done();
    expect(log.slice(3)).toEqual(["resize 10x5", "reset"]);
  });
});
