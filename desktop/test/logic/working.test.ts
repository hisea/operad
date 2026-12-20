// The working line's logic: the action table from the agents' real tool names,
// paths inside the work tree, the current step's time and when the line shows.
import { describe, expect, test } from "bun:test";
import type { MessageToolResult, TaskDetail, TaskSummary } from "../../src/api/operad-api";
import type { LiveStep, Step } from "../../src/logic/transcript";
import {
  actionWord,
  currentStepStartedAt,
  shownPath,
  stepElapsed,
  TOOL_ACTIONS,
  toolAction,
  workingLine,
  type WorkAction,
} from "../../src/logic/working";

const task = (state: TaskSummary["state"], extra: Partial<TaskSummary> = {}): Pick<TaskSummary, "id" | "owner" | "state" | "step"> => ({
  id: "261219-aaaa",
  owner: { type: "project", id: "web" },
  state,
  ...extra,
});

const live = (step: Step, at = 0): LiveStep => ({ step, at });
const thinking = (text = "weigh"): Step => ({ kind: "thinking", text });
const tool = (name: string, summary?: string, result: MessageToolResult = "running"): Step => ({
  kind: "tool",
  name,
  ...(summary === undefined ? {} : { summary }),
  result,
});

describe("the action table", () => {
  const expected: readonly [string, WorkAction][] = [
    // Claude
    ["Bash", "running"],
    ["Read", "reading"],
    ["Write", "editing"],
    ["Edit", "editing"],
    ["MultiEdit", "editing"],
    ["NotebookEdit", "editing"],
    ["Grep", "searching"],
    ["Glob", "searching"],
    ["WebSearch", "searching"],
    ["TodoWrite", "working"],
    ["AskUserQuestion", "working"],
    // Codex
    ["bash", "running"],
    ["edit", "editing"],
    ["web_search", "searching"],
    ["image_view", "reading"],
    ["image_gen", "working"],
    // pi
    ["read", "reading"],
    ["write", "editing"],
    ["grep", "searching"],
    ["find", "searching"],
    ["ls", "searching"],
    ["operad_ask", "working"],
    // Grok
    ["read_file", "reading"],
    ["write", "editing"],
    ["search_replace", "editing"],
    ["hashline_edit", "editing"],
    ["strreplace", "editing"],
    ["run_terminal_command", "running"],
    ["shell", "running"],
    ["list_dir", "searching"],
    ["list", "searching"],
    ["use_tool", "working"],
    ["web_search", "searching"],
    // agy
    ["view_file", "reading"],
    ["read_multiple_files", "reading"],
    ["write_file", "editing"],
    ["edit_file", "editing"],
    ["replace_file_content", "editing"],
    ["multi_replace_file_content", "editing"],
    ["write_to_file", "editing"],
    ["run_command", "running"],
    ["run_shell_command", "running"],
    ["list_directory", "searching"],
    ["search_files", "searching"],
    ["find_by_name", "searching"],
    ["grep_search", "searching"],
    ["call_mcp_tool", "working"],
    ["search_web", "searching"],
  ];
  test("maps every agent's real tool names to one action, and an unknown name to Working", () => {
    for (const [name, action] of expected) expect([name, toolAction(name)]).toEqual([name, action]);
    expect(toolAction("something_new")).toBe("working");
    expect(toolAction("mcp__notes__echo")).toBe("working");
  });

  test("the one table carries them all", () => {
    for (const [name, action] of expected) expect(TOOL_ACTIONS[name]).toBe(action);
  });

  test("says the approved words exactly", () => {
    expect((["thinking", "reading", "searching", "editing", "running", "working"] as const).map(actionWord)).toEqual([
      "Thinking",
      "Reading",
      "Searching",
      "Editing",
      "Running",
      "Working",
    ]);
  });
});

describe("paths from the task's folder down", () => {
  test("cuts a work-tree path to its suffix, relative paths stay as they are, and a project path cuts only at the server's folder", () => {
    expect(shownPath("/Users/p/project/.operad-worktrees/261219-aaaa/desktop/app/App.tsx")).toBe("desktop/app/App.tsx");
    expect(shownPath("C:\\work\\project\\.operad-worktrees\\t9\\src\\main.ts")).toBe("src\\main.ts");
    expect(shownPath("desktop/app/App.tsx")).toBe("desktop/app/App.tsx");
    expect(shownPath("ProjectPage")).toBe("ProjectPage");
    expect(shownPath("/Users/p/web/desktop/app/App.tsx", "/Users/p/web")).toBe("desktop/app/App.tsx");
    // No folder from the server: the path is left as it is, and no name matches it.
    expect(shownPath("/Users/p/web/desktop/app/App.tsx")).toBe("/Users/p/web/desktop/app/App.tsx");
    expect(shownPath("/Users/p/web/desktop/app/App.tsx", "/Users/p/other")).toBe("/Users/p/web/desktop/app/App.tsx");
  });

  test("a real path with a space is shortened when the tool reads or edits a file, and a command with a space stays whole", () => {
    const path = "/Users/p/web/.operad-worktrees/261219-aaaa/desktop/my app/App.tsx";
    expect(shownPath(path, undefined, true)).toBe("desktop/my app/App.tsx");
    expect(shownPath("/Users/p/web/my docs/App.tsx", "/Users/p/web", true)).toBe("my docs/App.tsx");
    expect(shownPath(path)).toBe(path);
    for (const name of ["Read", "Edit"]) {
      expect(
        workingLine({
          task: task("working", { step: "work" }),
          steps: [live(tool(name, path))],
          output: "",
          now: 1_000,
        }),
      ).toMatchObject({ object: "desktop/my app/App.tsx" });
    }
    const command = `cat ${path}`;
    expect(
      workingLine({
        task: task("working", { step: "work" }),
        steps: [live(tool("Bash", command))],
        output: "",
        now: 1_000,
      }),
    ).toMatchObject({ object: command });
  });

  test("keeps a command whole, even one with a work-tree path in it", () => {
    const command = "cat /Users/p/project/.operad-worktrees/t9/desktop/app/App.tsx";
    expect(shownPath(command)).toBe(command);
    expect(shownPath("/bin/cat /Users/p/project/.operad-worktrees/t9/desktop/app/App.tsx")).toBe(
      "/bin/cat /Users/p/project/.operad-worktrees/t9/desktop/app/App.tsx",
    );
    expect(
      workingLine({
        task: task("working", { step: "work" }),
        steps: [live(tool("run_command", command))],
        output: "",
        now: 1_000,
      }),
    ).toMatchObject({ word: "Running", object: command, announce: "Running" });
  });
});

describe("the current step's time", () => {
  const detail = (links: TaskDetail["links"]): Pick<TaskDetail, "links"> => (links === undefined ? {} : { links });
  test("uses the open link's latest entry and the injected clock, and is nothing without an open link", () => {
    const links = [
      { number: 1, kind: "code", state: "passed", startedAt: 1_000, endedAt: 2_000 },
      { number: 2, kind: "check", state: "open", startedAt: 10_000, reenteredAt: [20_000] },
    ];
    expect(currentStepStartedAt(detail(links))).toBe(20_000);
    expect(stepElapsed(detail(links), 150_000)).toBe("2m 10s");
    expect(stepElapsed(detail(links), 20_000)).toBe("0s");
    expect(currentStepStartedAt(detail([{ number: 1, kind: "code", state: "passed", startedAt: 1, endedAt: 2 }]))).toBeUndefined();
    expect(stepElapsed(undefined, 20_000)).toBeUndefined();
  });
});

describe("the working line", () => {
  const detail = { links: [{ number: 1, kind: "code", state: "open", startedAt: 0 }] };

  test("shows Thinking when nothing is reported yet or the latest step is thinking", () => {
    expect(workingLine({ task: task("working", { step: "work" }), steps: [], output: "", detail, now: 8_000 })).toEqual({
      word: "Thinking",
      time: "8s",
      announce: "Thinking",
    });
    expect(workingLine({ task: task("working", { step: "work" }), steps: [live(thinking())], output: "", detail, now: 8_000 })).toMatchObject({
      word: "Thinking",
      announce: "Thinking",
    });
  });

  test("shows the latest tool call's action and its object, from the table", () => {
    expect(
      workingLine({
        task: task("working", { step: "work" }),
        steps: [live(tool("Read", "/Users/p/web/.operad-worktrees/261219-aaaa/desktop/app/App.tsx")), live(tool("Read", "/Users/p/web/.operad-worktrees/261219-aaaa/desktop/app/Pages.tsx"))],
        output: "",
        detail,
        now: 72_000,
      }),
    ).toEqual({ word: "Reading", object: "desktop/app/Pages.tsx", time: "1m 12s", announce: "Reading" });
    expect(
      workingLine({ task: task("working", { step: "work" }), steps: [live(tool("run_command", "bun test test/a.test.ts"))], output: "", detail, now: 5_000 }),
    ).toMatchObject({ word: "Running", object: "bun test test/a.test.ts", announce: "Running" });
  });

  test("prepare, merge, a bot task and a review task stand without a time when no link is open", () => {
    const oldLinks = { links: [{ number: 1, kind: "code", state: "passed", startedAt: 0, endedAt: 1_000 }] };
    for (const [step, word] of [["prepare", "Preparing"], ["merge", "Merging"]] as const) {
      expect(
        workingLine({ task: task("working", { step }), steps: [], output: "", detail: oldLinks, now: 99_000 }),
      ).toEqual({ word, announce: word });
    }
    expect(
      workingLine({ task: task("working", { step: "work", owner: { type: "bot", id: "mail" } }), steps: [], output: "", now: 99_000 }),
    ).toEqual({ word: "Thinking", announce: "Thinking" });
    // A review task's detail carries no links.
    expect(
      workingLine({ task: task("working", { step: "work", id: "review-1" }), steps: [], output: "", now: 99_000 }),
    ).toEqual({ word: "Thinking", announce: "Thinking" });
  });

  test("shows Working for an unknown tool, and the check and review words with no action", () => {
    expect(
      workingLine({ task: task("working", { step: "work" }), steps: [live(tool("mystery_tool", "x"))], output: "", detail, now: 1_000 }),
    ).toMatchObject({ word: "Working", announce: "Working" });
    expect(
      workingLine({ task: task("working", { step: "check" }), steps: [live(tool("run_command", "bun test"))], output: "", detail, now: 1_000 }),
    ).toEqual({ word: "Running checks", time: "1s", announce: "Running checks" });
    expect(
      workingLine({ task: task("working", { step: "review" }), steps: [], output: "", detail, now: 1_000 }),
    ).toEqual({ word: "in review", time: "1s", announce: "in review" });
  });

  test("is hidden when the task is not working or while words arrive", () => {
    for (const state of ["queued", "pending", "done", "closed"] as const) {
      expect(workingLine({ task: task(state), steps: [live(tool("Read", "a.ts"))], output: "", detail, now: 1 })).toBeUndefined();
    }
    expect(
      workingLine({ task: task("working", { step: "work" }), steps: [live(tool("Read", "a.ts"))], output: "Hello", detail, now: 1 }),
    ).toBeUndefined();
  });

  test("the screen reader only gets the state word, not the file or the time", () => {
    const first = workingLine({
      task: task("working", { step: "work" }),
      steps: [live(tool("Read", "a.ts"))],
      output: "",
      detail,
      now: 1_000,
    });
    const second = workingLine({
      task: task("working", { step: "work" }),
      steps: [live(tool("Read", "a.ts")), live(tool("Read", "b.ts"))],
      output: "",
      detail,
      now: 2_000,
    });
    expect(first?.announce).toBe("Reading");
    expect(second?.announce).toBe("Reading");
    const changed = workingLine({
      task: task("working", { step: "work" }),
      steps: [live(tool("Edit", "b.ts"))],
      output: "",
      detail,
      now: 2_000,
    });
    expect(changed?.announce).toBe("Editing");
  });
});
