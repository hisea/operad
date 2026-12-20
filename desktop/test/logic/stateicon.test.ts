import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import type { TaskState, TaskSummary } from "../../src/api/operad-api";
import { STATE_ICONS } from "../../src/logic/icons";
import { STATE_ICON_NAMES, stateIcon } from "../../src/logic/stateicon";

const DESKTOP = join(import.meta.dir, "..", "..");
const task = (state: TaskState, extra: Partial<TaskSummary> = {}): Pick<TaskSummary, "state" | "step" | "reason"> => ({ state, ...extra });

describe("a task's state icon", () => {
  test("queued: a dashed ring when the server gives a reason it waits, a plain ring when it gives none or an empty one", () => {
    expect(stateIcon(task("queued", { reason: "waiting for 261217-xpwm" }))).toEqual({ name: "state-waiting", color: "weak" });
    expect(stateIcon(task("queued"))).toEqual({ name: "state-queued", color: "weak" });
    expect(stateIcon(task("queued", { reason: "" }))).toEqual({ name: "state-queued", color: "weak" });
  });

  test("working: by step, every step the server sends", () => {
    expect(stateIcon(task("working", { step: "prepare" }))).toEqual({ name: "state-working", color: "step" });
    expect(stateIcon(task("working", { step: "work" }))).toEqual({ name: "state-working", color: "step" });
    expect(stateIcon(task("working", { step: "merge" }))).toEqual({ name: "state-merging", color: "step" });
    expect(stateIcon(task("working", { step: "merge", reason: 'queue "checks" is full' }))).toEqual({ name: "state-merging", color: "step" });
    expect(stateIcon(task("working"))).toEqual({ name: "state-working", color: "step" });
    expect(stateIcon(task("working", { step: "check" }))).toEqual({ name: "state-checking", color: "step" });
    expect(stateIcon(task("working", { step: "review" }))).toEqual({ name: "state-reviewing", color: "step" });
  });

  test("a working task with a question open asks a question, whatever its step", () => {
    for (const step of ["prepare", "work", "check", "merge", "review"] as const) {
      expect(stateIcon(task("working", { step }), { asking: true })).toEqual({ name: "state-asking", color: "warn" });
    }
    expect(stateIcon(task("working", { step: "merge", reason: 'queue "checks" is full' }), { asking: true })).toEqual({ name: "state-asking", color: "warn" });
  });

  test("pending: an exclamation mark, a cross when its checks failed", () => {
    expect(stateIcon(task("pending"))).toEqual({ name: "state-pending", color: "warn" });
    expect(stateIcon(task("pending"), { checksFailed: false })).toEqual({ name: "state-pending", color: "warn" });
    expect(stateIcon(task("pending"), { checksFailed: true })).toEqual({ name: "state-failed", color: "err" });
  });

  test("done is a check in a disc; closed, which the board does not draw, is the faint ring", () => {
    expect(stateIcon(task("done"))).toEqual({ name: "state-done", color: "ink" });
    expect(stateIcon(task("closed"))).toEqual({ name: "state-later", color: "faint" });
  });

  test("only a pending task shows a failed check, and only a working one asks", () => {
    expect(stateIcon(task("done"), { checksFailed: true, asking: true }).name).toBe("state-done");
    expect(stateIcon(task("queued"), { checksFailed: true, asking: true }).name).toBe("state-queued");
    expect(stateIcon(task("pending"), { asking: true }).name).toBe("state-pending");
    expect(stateIcon(task("working", { step: "check" }), { checksFailed: true }).name).toBe("state-checking");
  });

  test("every state and step the server sends has a drawing, and all twelve drawings are reached", () => {
    const api = JSON.parse(readFileSync(join(DESKTOP, "..", "src", "connection", "api.json"), "utf8")) as {
      components: { schemas: { TaskState: { enum: TaskState[] }; TaskStep: { enum: NonNullable<TaskSummary["step"]>[] } } };
    };
    const reached = new Set<string>();
    for (const state of api.components.schemas.TaskState.enum) {
      for (const step of [undefined, ...api.components.schemas.TaskStep.enum]) {
        for (const reason of [undefined, "waiting for x"]) {
          for (const flags of [{}, { checksFailed: true }, { asking: true }, { paused: true }]) {
            const extra: Partial<TaskSummary> = { ...(step === undefined ? {} : { step }), ...(reason === undefined ? {} : { reason }) };
            const found = stateIcon(task(state, extra), flags);
            reached.add(found.name);
            expect(STATE_ICONS[found.name]).toContain("<svg");
          }
        }
      }
    }
    expect([...reached].sort()).toEqual([...STATE_ICON_NAMES].sort());
  });
});

describe("the drawings", () => {
  test("are the board's, stroke 1.5 on a 20 grid, and a disc's glyph is cut out in the mark color", () => {
    expect(Object.keys(STATE_ICONS).sort()).toEqual([...STATE_ICON_NAMES].sort());
    for (const name of STATE_ICON_NAMES) {
      expect(STATE_ICONS[name]).toContain('viewBox="0 0 20 20"');
      expect(STATE_ICONS[name]).toContain('stroke-width="1.5"');
    }
    for (const name of ["state-pending", "state-failed", "state-done", "state-asking"] as const) {
      expect(STATE_ICONS[name]).toContain('<circle cx="10" cy="10" r="7.9" fill="currentColor" stroke="none"/>');
      expect(STATE_ICONS[name]).toContain("var(--mark,currentColor)");
    }
    expect(STATE_ICONS["state-working"]).toContain('<path d="M10 3a7 7 0 0 0 0 14z" fill="currentColor"/>');
    expect(STATE_ICONS["state-merging"]).toContain('<path d="M5.5 17c0-4.2 4.5-5 4.5-9M14.5 17c0-4.2-4.5-5-4.5-9M10 8V3.4M7.3 6L10 3.3 12.7 6"/>');
    expect(STATE_ICONS["state-checking"]).toContain('<path d="M10 3a7 7 0 1 0 7 7h-7z" fill="currentColor"/>');
    expect(STATE_ICONS["state-reviewing"]).toContain('<circle cx="9" cy="9" r="5.6"/><path d="M13.2 13.2L17 17"/>');
    expect(STATE_ICONS["state-waiting"]).toContain('stroke-dasharray="2.6 3.2"');
    expect(STATE_ICONS["state-pending"]).toContain('d="M10 6v4.6M10 13.7v.1"');
    expect(STATE_ICONS["state-failed"]).toContain('d="M7.3 7.3l5.4 5.4M12.7 7.3l-5.4 5.4"');
    expect(STATE_ICONS["state-done"]).toContain('d="M6.6 10.3l2.3 2.3 4.5-4.9"');
    expect(STATE_ICONS["state-paused"]).toContain('d="M7.5 5.4v9.2M12.5 5.4v9.2"');
    expect(stateIcon(task("queued"), { paused: true })).toEqual({ name: "state-paused", color: "weak" });
    expect(STATE_ICONS["state-asking"]).toContain('d="M7.9 8a2.2 2.2 0 1 1 3.3 1.9c-.7.4-1.2.9-1.2 1.7M10 14v.1"');
  });
});
