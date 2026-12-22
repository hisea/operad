// What a person may do with an opened task and what a refusal of it says, both apps'
// (../../src/logic/taskcontrols.ts). Signals here are plain values.
import { describe, expect, test } from "bun:test";
import { OperadApiError, type CheckResult, type OperadClient, type TaskSummary } from "../../src/api/operad-api";
import type { Cell } from "../../src/logic/chatsession";
import { taskControls, type DoneAsk, type TaskControlsOptions } from "../../src/logic/taskcontrols";
import { fakeClient } from "../fake";

function cell<T>(first: T): Cell<T> {
  let value = first;
  return Object.assign((): T => value, {
    set: (next: T) => {
      value = next;
    },
    update: (change: (now: T) => T) => {
      value = change(value);
    },
  });
}

const TASK: TaskSummary = { id: "t1", owner: { type: "project", id: "web" }, state: "pending", queue: "", chat: "c1", createdAt: 0, updatedAt: 0 };
const FAILED: CheckResult = { passed: false, current: true, reason: "1 test failed" } as CheckResult;
const FINDINGS = 'the review of "t1" has major or critical findings; reply to the task to fix them, or a person can confirm to accept past them';
const UNCHECKED = 'the task "t1" has not passed its checks on the latest work; a person can confirm to merge it without them';

function make(answers: Partial<OperadClient>, options: Partial<TaskControlsOptions> = {}) {
  const fake = fakeClient(answers);
  const holds = { refusal: cell<string | undefined>(undefined), confirmDone: cell<DoneAsk | undefined>(undefined), confirmClose: cell(false) };
  const done: (readonly [TaskSummary, string | undefined])[] = [];
  const controls = taskControls({
    client: fake.client,
    task: () => TASK,
    check: () => undefined,
    mayAccept: () => false,
    dependents: () => [],
    holds,
    done: (task, merging) => done.push([task, merging]),
    ...options,
  });
  return { fake, holds, controls, done };
}

const settled = (): Promise<void> => Promise.resolve().then(() => undefined);

describe("Done", () => {
  test("past failed checks it asks first, and sends what was confirmed", async () => {
    const { fake, holds, controls } = make({ doneTask: () => Promise.resolve(TASK) }, { check: () => FAILED });
    controls.requestDone();
    expect(holds.confirmDone()).toEqual({ reason: "1 test failed", body: { pastFailedChecks: true } });
    expect(controls.asking()).toBe(true);
    expect(fake.of("doneTask")).toEqual([]);
    controls.confirmDoneAnyway();
    await settled();
    expect(fake.of("doneTask")[0]?.args).toEqual(["t1", { pastFailedChecks: true }]);
    expect(holds.confirmDone()).toBeUndefined();
  });

  for (const [name, line, body] of [
    ["findings", FINDINGS, { pastReviewFindings: true }],
    ["unchecked work", UNCHECKED, { pastFailedChecks: true }],
  ] as const) {
    test(`a refusal for ${name} is a question, with the server's words`, async () => {
      const { holds, controls } = make({ doneTask: () => Promise.reject(new OperadApiError(409, line)) });
      controls.requestDone();
      await settled();
      expect(holds.confirmDone()).toEqual({ reason: line, body });
      expect(holds.refusal()).toBeUndefined();
      // Refused again with that confirmed, it is a refusal.
      controls.confirmDoneAnyway();
      await settled();
      expect(holds.refusal()).toBe(line);
      expect(holds.confirmDone()).toBeUndefined();
    });
  }

  test("what waits for the task says merging starts", async () => {
    const { controls, done } = make({ doneTask: () => Promise.resolve(TASK) }, { dependents: () => [{ ...TASK, id: "t2", title: "Ship it" }] });
    controls.requestDone();
    await settled();
    expect(done).toEqual([[TASK, "Merging. When it is merged, Ship it starts."]]);
  });
});

const CALLS = [
  ["runChecksAgain", "runChecksAgain"],
  ["moveToFront", "moveTaskToFront"],
  ["confirmCloseNow", "closeTask"],
  ["requestDone", "doneTask"],
] as const;

describe("a call", () => {
  for (const [press, call] of CALLS) {
    test(`${press}: a refusal is the server's line; with the page left, nothing is shown`, async () => {
      let left = false;
      const { holds, controls, done } = make({ [call]: () => Promise.reject(new OperadApiError(409, "no")) }, { gone: () => left });
      controls[press]();
      await settled();
      expect(holds.refusal()).toBe("no");
      holds.refusal.set(undefined);
      left = true;
      controls[press]();
      await settled();
      expect(holds.refusal()).toBeUndefined();
      expect(done).toEqual([]);
    });
  }

  test("a second press while one is under way does nothing, where the page holds that", () => {
    for (const [busy, calls] of [[cell(false), 1], [undefined, 2]] as const) {
      const { fake, controls } = make({ runChecksAgain: () => new Promise(() => undefined) }, busy === undefined ? {} : { busy });
      controls.runChecksAgain();
      controls.runChecksAgain();
      expect(fake.of("runChecksAgain")).toHaveLength(calls);
    }
  });

  test("Close asks first; a page that asks elsewhere is told which question", () => {
    const here = make({});
    here.controls.requestClose();
    expect(here.holds.confirmClose()).toBe(true);
    here.controls.cancelClose();
    expect(here.holds.confirmClose()).toBe(false);
    const asked: string[] = [];
    const elsewhere = make({}, { check: () => FAILED, onOpenRisk: (risk) => asked.push(risk) });
    elsewhere.controls.requestClose();
    elsewhere.controls.requestDone();
    expect(asked).toEqual(["close", "failedChecks"]);
    expect(elsewhere.controls.asking()).toBe(false);
  });
});
