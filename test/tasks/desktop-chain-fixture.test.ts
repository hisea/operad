/**
 * The chains of seven tasks as the server sends them (`chainProgress`, `taskChainView`, `taskLinksView`), built with the server's own
 * functions. The desktop's table test reads a copy of this output (`desktop/test/logic/server-chains.json`); this test keeps the copy
 * equal to what the server makes. After a change of the server's side: `UPDATE_DESKTOP_FIXTURE=1 bun test test/tasks/desktop-chain-fixture.test.ts`.
 */

import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import type { ChainLink, Task } from "../../src/index.ts";
import { chainProgress } from "../../src/tasks/chain-progress.ts";
import {
  beginCheckLink,
  beginReviewLink,
  beginWorkLink,
  endOpenLink,
  restartLinks,
} from "../../src/tasks/links.ts";
import { taskChainView, taskLinksView } from "../../src/tasks/view.ts";

const FIXTURE = new URL("../../desktop/test/logic/server-chains.json", import.meta.url);

const CHAIN: readonly ChainLink[] = [
  { kind: "code", doer: "agent", changes: true, reviews: false, queue: "q" },
  { kind: "check", doer: "exec", changes: false, reviews: false, commands: ["bun test"] },
  { kind: "review", doer: "agent", changes: false, reviews: true },
];

function base(more: Partial<Task>): Task {
  return {
    id: "t",
    owner: { type: "project", id: "p" },
    opener: { type: "session", id: "lead" },
    messages: [{ text: "do it", time: 1 }],
    rules: { after: [], queue: "q", checks: ["bun test"], doneBy: "accept", openerAuthorised: true },
    state: "working",
    fails: 0,
    head: 1,
    checked: -1,
    merged: -1,
    accepted: false,
    waived: [],
    changed: true,
    prepareRun: 0,
    createdAt: 1,
    updatedAt: 1,
    chain: CHAIN,
    links: [],
    ...more,
  };
}

/** The server's work: each step is a call of the function that does it. */
function scenarios(): Record<string, Task> {
  const queued = base({ state: "queued" });
  const prepare = base({ step: "prepare", chainRun: { position: 0, rounds: 0, news: 1 } });
  const first = beginWorkLink({ ...prepare, step: "work" }, 1_000);
  // A check that failed and ran again: the first check returned to the code by failure, the code was entered again, the check began once more.
  let failedTwice = beginWorkLink(base({ step: "work", chainRun: { position: 0, rounds: 0, news: 1 } }), 1_000);
  failedTwice = endOpenLink(failedTwice, 2_000, "passed", { commit: "c1" });
  failedTwice = beginCheckLink({ ...failedTwice, step: "check", chainRun: { position: 1, rounds: 0, news: 1 } }, 2_100);
  failedTwice = endOpenLink(failedTwice, 3_000, "returned", { returnedTo: 1, returnedBy: "failure" });
  failedTwice = beginWorkLink({ ...failedTwice, step: "work", chainRun: { position: 0, rounds: 1, news: 1 } }, 3_100);
  failedTwice = endOpenLink(failedTwice, 4_000, "passed", { commit: "c2" });
  failedTwice = beginCheckLink({ ...failedTwice, step: "check", chainRun: { position: 1, rounds: 1, news: 1 } }, 4_100);
  failedTwice = endOpenLink(failedTwice, 5_000, "failed");
  failedTwice = { ...failedTwice, state: "pending", step: undefined };
  // A step gone back into: the review sent the work back, so the code link was entered again; the check passed, the review runs.
  let goneBack = beginWorkLink(base({ step: "work", chainRun: { position: 0, rounds: 0, news: 1 } }), 1_000);
  goneBack = endOpenLink(goneBack, 2_000, "passed", { commit: "c1" });
  goneBack = beginCheckLink({ ...goneBack, step: "check", chainRun: { position: 1, rounds: 0, news: 1 } }, 2_100);
  goneBack = endOpenLink(goneBack, 3_000, "passed", { commit: "c1" });
  goneBack = beginReviewLink({ ...goneBack, step: "review", chainRun: { position: 2, rounds: 0, news: 1 } }, 3_100, "t-r1", "c1");
  goneBack = endOpenLink(goneBack, 4_000, "returned", { returnedTo: 1, returnedBy: "failure" });
  goneBack = beginWorkLink({ ...goneBack, step: "work", chainRun: { position: 0, rounds: 1, news: 1 } }, 4_100);
  // A restart in the middle: the code link was running when the server started again; it is ended and a new one begins.
  const restarted = restartLinks(
    beginWorkLink(base({ step: "work", chainRun: { position: 0, rounds: 0, news: 1 } }), 1_000),
    2_000,
  );
  // Done: every link passed.
  let done = beginWorkLink(base({ step: "work", chainRun: { position: 0, rounds: 0, news: 1 } }), 1_000);
  done = endOpenLink(done, 2_000, "passed", { commit: "c1" });
  done = beginCheckLink({ ...done, step: "check", chainRun: { position: 1, rounds: 0, news: 1 } }, 2_100);
  done = endOpenLink(done, 3_000, "passed", { commit: "c1" });
  done = beginReviewLink({ ...done, step: "review", chainRun: { position: 2, rounds: 0, news: 1 } }, 3_100, "t-r1", "c1");
  done = endOpenLink(done, 4_000, "passed", { commit: "c1" });
  done = { ...done, state: "done", step: undefined, chainRun: undefined };
  return { queued, prepare, first, failedTwice, goneBack, restarted, done };
}

/** What the desktop is sent: the task's state and progress, and the detail's chain and links. */
function sent(task: Task): Record<string, unknown> {
  return {
    state: task.state,
    ...(task.step === undefined ? {} : { step: task.step }),
    progress: chainProgress(task),
    chain: taskChainView(task),
    links: taskLinksView(task),
  };
}

test("the desktop's copy of the server's chains is what the server makes", () => {
  const made = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(scenarios()).map(([name, task]) => [name, sent(task)]))));
  if (process.env["UPDATE_DESKTOP_FIXTURE"] === "1") writeFileSync(FIXTURE, `${JSON.stringify(made, null, 2)}\n`);
  expect(JSON.parse(readFileSync(FIXTURE, "utf8"))).toEqual(made);
});
