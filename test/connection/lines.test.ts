import { afterAll, describe, expect, test } from "bun:test";
import { noteLine, taskReasonLine } from "../../src/connection/lines.ts";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture, toAcceptance } from "./http-support.ts";

afterAll(cleanupTempRoots);

describe("the codes and data of task waiting reasons", () => {
  test("every waiting reason the server makes has a code with its data and its English text", () => {
    expect(taskReasonLine("waiting for acceptance")).toEqual({ code: "waiting-for-acceptance", text: "waiting for acceptance" });
    expect(taskReasonLine("waiting for confirmation")).toEqual({ code: "waiting-for-confirmation", text: "waiting for confirmation" });
    expect(taskReasonLine("paused")).toEqual({ code: "paused", text: "paused" });
    expect(taskReasonLine("waiting for tasks: t1, t2")).toEqual({
      code: "waiting-for-tasks",
      text: "waiting for tasks: t1, t2",
      tasks: ["t1", "t2"],
    });
    expect(taskReasonLine("starts at 9000")).toEqual({ code: "starts-at", text: "starts at 9000", at: 9000 });
    expect(taskReasonLine("next at 1500")).toEqual({ code: "next-at", text: "next at 1500", at: 1500 });
    expect(taskReasonLine("skipped 2 times, next at 4500")).toEqual({
      code: "skipped-times-next-at",
      text: "skipped 2 times, next at 4500",
      times: 2,
      at: 4500,
    });
    expect(taskReasonLine("waiting to merge")).toEqual({ code: "waiting-to-merge", text: "waiting to merge" });
    expect(taskReasonLine('waiting for a place in queue "q"')).toEqual({
      code: "waiting-for-place",
      text: 'waiting for a place in queue "q"',
      queue: "q",
    });
    expect(taskReasonLine('queue "q" is full')).toEqual({ code: "queue-full", text: 'queue "q" is full', queue: "q" });
    expect(taskReasonLine('queue "q" has no agents')).toEqual({ code: "queue-has-no-agents", text: 'queue "q" has no agents', queue: "q" });
    expect(taskReasonLine('queue "q" has no settings')).toEqual({ code: "queue-has-no-settings", text: 'queue "q" has no settings', queue: "q" });
    expect(taskReasonLine('queue "q" is not in the project settings')).toEqual({
      code: "queue-not-in-settings",
      text: 'queue "q" is not in the project settings',
      queue: "q",
    });
    expect(taskReasonLine('queue "q" names worker node "linux", which the home does not know')).toEqual({
      code: "queue-names-unknown-node",
      text: 'queue "q" names worker node "linux", which the home does not know',
      queue: "q",
      node: "linux",
    });
    expect(taskReasonLine('waiting for an agent in queue "q": waiting for claude: 1 of 1 session in use (running: a)')).toEqual({
      code: "waiting-for-agent",
      text: 'waiting for an agent in queue "q": waiting for claude: 1 of 1 session in use (running: a)',
      queue: "q",
      agent: "claude",
      used: 1,
      limit: 1,
      holders: ["a"],
    });
    expect(taskReasonLine('no agent in queue "q" allows model "m"; allowed models: a, b')).toEqual({
      code: "no-agent-for-model",
      text: 'no agent in queue "q" allows model "m"; allowed models: a, b',
      queue: "q",
      model: "m",
      models: ["a", "b"],
    });
    expect(taskReasonLine("after task a, b was closed")).toEqual({
      code: "after-task-closed",
      text: "after task a, b was closed",
      tasks: ["a", "b"],
    });
    expect(taskReasonLine('project "alpha" is not served')).toEqual({
      code: "project-not-served",
      text: 'project "alpha" is not served',
      id: "alpha",
    });
    expect(taskReasonLine("prepare failed: bad")).toEqual({ code: "prepare-failed", text: "prepare failed: bad", detail: "bad" });
    expect(taskReasonLine("check failed 3 times: the command exited 1")).toEqual({
      code: "check-failed",
      text: "check failed 3 times: the command exited 1",
      times: 3,
      detail: "the command exited 1",
    });
    expect(taskReasonLine("review is clean")).toEqual({ code: "review-is-clean", text: "review is clean" });
    expect(taskReasonLine("review gave no findings")).toEqual({ code: "review-gave-no-findings", text: "review gave no findings" });
    expect(taskReasonLine("review found major problems 2 times")).toEqual({
      code: "review-found-major-problems",
      text: "review found major problems 2 times",
      times: 2,
    });
    expect(taskReasonLine("changes files only the person accepts: one.txt, two.txt")).toEqual({
      code: "changes-files-only-person-accepts",
      text: "changes files only the person accepts: one.txt, two.txt",
      files: ["one.txt", "two.txt"],
    });
    expect(taskReasonLine("could not accept after review: after task a was closed")).toEqual({
      code: "could-not-accept-after-review",
      text: "could not accept after review: after task a was closed",
      detail: "after task a was closed",
    });
    expect(taskReasonLine("review could not be opened")).toEqual({ code: "review-could-not-be-opened", text: "review could not be opened" });
    expect(taskReasonLine("review failed: boom")).toEqual({ code: "review-failed", text: "review failed: boom", detail: "boom" });
    expect(taskReasonLine("the review was closed")).toEqual({ code: "review-was-closed", text: "the review was closed" });
    expect(taskReasonLine('worker node "linux" does not answer')).toEqual({
      code: "worker-node-does-not-answer",
      text: 'worker node "linux" does not answer',
      node: "linux",
    });
    expect(taskReasonLine('worker node "linux" could not take the content')).toEqual({
      code: "worker-node-could-not-take",
      text: 'worker node "linux" could not take the content',
      node: "linux",
    });
    expect(taskReasonLine("merge failed: conflict")).toEqual({ code: "merge-failed", text: "merge failed: conflict", detail: "conflict" });
    expect(taskReasonLine("code failed: stopped")).toEqual({ code: "link-failed", text: "code failed: stopped", kind: "code", detail: "stopped" });
    expect(taskReasonLine("code was closed")).toEqual({ code: "link-closed", text: "code was closed", kind: "code" });
    expect(taskReasonLine("code changed files")).toEqual({ code: "link-changed-files", text: "code changed files", kind: "code" });
    expect(taskReasonLine("package changed files: a.txt, b.txt")).toEqual({
      code: "link-changed-files",
      text: "package changed files: a.txt, b.txt",
      kind: "package",
      files: ["a.txt", "b.txt"],
    });
    expect(taskReasonLine("the plan was closed")).toEqual({ code: "link-closed", text: "the plan was closed", kind: "plan" });
    expect(taskReasonLine("code could not be opened")).toEqual({ code: "link-could-not-be-opened", text: "code could not be opened", kind: "code" });
    expect(taskReasonLine("the agent stopped (failed): detail")).toEqual({
      code: "agent-stopped",
      text: "the agent stopped (failed): detail",
      detail: "failed: detail",
    });
    expect(taskReasonLine("the agent stopped (timeout): the command (x) exited 1")).toEqual({
      code: "agent-stopped",
      text: "the agent stopped (timeout): the command (x) exited 1",
      detail: "timeout: the command (x) exited 1",
    });
    expect(taskReasonLine("the agent stopped (failed (one)): detail (two)")).toEqual({
      code: "agent-stopped",
      text: "the agent stopped (failed (one)): detail (two)",
      detail: "failed (one): detail (two)",
    });
  });

  test("an unknown reason keeps its English as a text line", () => {
    expect(taskReasonLine("something new")).toEqual({ code: "text", text: "something new" });
  });
});

describe("the codes and data of the server's lines in chats", () => {
  test("every server line has a code with its data and the same English text", () => {
    expect(noteLine("Accepted after review r1.")).toEqual({
      code: "accepted-after-review",
      text: "Accepted after review r1.",
      id: "r1",
    });
    expect(noteLine("Accepted by the person, relayed by lead.")).toEqual({
      code: "accepted-by-relayed",
      text: "Accepted by the person, relayed by lead.",
      session: "lead",
    });
    expect(noteLine("Merged into main.")).toEqual({ code: "merged-into", text: "Merged into main.", branch: "main" });
    expect(noteLine("Merged into main without passing its checks.")).toEqual({
      code: "merged-unchecked",
      text: "Merged into main without passing its checks.",
      branch: "main",
    });
    expect(noteLine("The work tree was kept because it has uncommitted changes.")).toEqual({
      code: "work-tree-kept",
      text: "The work tree was kept because it has uncommitted changes.",
    });
    expect(noteLine("nothing to do")).toEqual({ code: "nothing-to-do", text: "nothing to do" });
    expect(noteLine("Review started: reading the recent chats.")).toEqual({
      code: "bot-review-started",
      text: "Review started: reading the recent chats.",
    });
    expect(noteLine("Review ended: 2 proposals.")).toEqual({
      code: "bot-review-ended",
      text: "Review ended: 2 proposals.",
      proposals: 2,
      expired: 0,
    });
    expect(noteLine("Review ended: 1 proposal; 1 expired line removed.")).toEqual({
      code: "bot-review-ended",
      text: "Review ended: 1 proposal; 1 expired line removed.",
      proposals: 1,
      expired: 1,
    });
    expect(noteLine("Review ended: nothing to propose.")).toEqual({
      code: "bot-review-ended",
      text: "Review ended: nothing to propose.",
      proposals: 0,
      expired: 0,
    });
    expect(noteLine("Review failed: boom.")).toEqual({
      code: "bot-review-failed",
      text: "Review failed: boom.",
      detail: "boom",
    });
    expect(noteLine("Changed without a proposal: ada/memory/index.md.")).toEqual({
      code: "changed-without-proposal",
      text: "Changed without a proposal: ada/memory/index.md.",
      paths: ["ada/memory/index.md"],
    });
    expect(noteLine("Changed without a proposal: ada/memory/index.md (task t7).")).toEqual({
      code: "changed-without-proposal",
      text: "Changed without a proposal: ada/memory/index.md (task t7).",
      paths: ["ada/memory/index.md"],
      detail: "t7",
    });
    expect(noteLine("Tool servers of other makers are off: they could not be looked at.")).toEqual({
      code: "tool-servers-off",
      text: "Tool servers of other makers are off: they could not be looked at.",
      reason: "they could not be looked at",
    });
    expect(noteLine('Tool server "files" is off: it could not be started.')).toEqual({
      code: "tool-server-off",
      text: 'Tool server "files" is off: it could not be started.',
      toolServer: "files",
      reason: "it could not be started",
    });
    expect(noteLine("Changed .operad/project.json.")).toEqual({
      code: "settings-changed",
      text: "Changed .operad/project.json.",
      detail: ".operad/project.json",
      restarted: false,
    });
    expect(noteLine("Did not change .operad/project.json. The server had started again.")).toEqual({
      code: "settings-declined",
      text: "Did not change .operad/project.json. The server had started again.",
      detail: ".operad/project.json",
      restarted: true,
    });
    expect(noteLine("Did not change .operad/project.json: the file changed after the proposal.")).toEqual({
      code: "settings-out-of-date",
      text: "Did not change .operad/project.json: the file changed after the proposal.",
      detail: ".operad/project.json",
      restarted: false,
    });
    expect(noteLine("a line of the server")).toEqual({ code: "text", text: "a line of the server" });
  });
});

describe("the HTTP interface carries the lines beside the English", () => {
  test("a task's reason has reasonLine and keeps reason, and a chat note has line and keeps text", async () => {
    const f = await httpFixture();
    const opened = await f.api.openTask("alpha", { title: "quiet", text: "do quiet" });
    toAcceptance(f, opened.id);
    const detail = await f.api.readTask(opened.id);
    expect(detail.reason).toBe("waiting for acceptance");
    expect(detail.reasonLine).toEqual({ code: "waiting-for-acceptance", text: "waiting for acceptance" });

    f.chats.note("project-alpha", "Accepted after review r1.");
    const chat = await f.api.readChat("project-alpha");
    const note = chat.messages.find((message) => message.from === "note");
    expect(note?.text).toBe("Accepted after review r1.");
    expect(note?.line).toEqual({ code: "accepted-after-review", text: "Accepted after review r1.", id: "r1" });
    await f.stop();
  });
});
