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
    expect(taskReasonLine("the review stopped")).toEqual({ code: "review-stopped", text: "the review stopped" });
    expect(taskReasonLine("checks run again")).toEqual({ code: "checks-run-again", text: "checks run again" });
    expect(taskReasonLine("checks changed, run again")).toEqual({ code: "checks-changed-run-again", text: "checks changed, run again" });
    expect(taskReasonLine("checks failed")).toEqual({ code: "checks-failed", text: "checks failed" });
    expect(taskReasonLine("the checks failed")).toEqual({ code: "checks-failed", text: "the checks failed" });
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

  test("every reason the server can store has a code other than text", () => {
    const reasons = [
      "waiting for acceptance",
      "waiting for confirmation",
      "paused",
      "waiting for tasks: t1, t2",
      'project "alpha" is not served',
      "skipped 2 times, next at 4500",
      "next at 1500",
      "starts at 9000",
      "waiting to merge",
      'waiting for a place in queue "q"',
      'queue "q" is full',
      'queue "q" has no agents',
      'queue "q" has no settings',
      'queue "q" is not in the project settings',
      'queue "q" names worker node "linux", which the home does not know',
      'waiting for an agent in queue "q": waiting for claude: 1 of 1 session in use (running: a)',
      'no agent in queue "q" allows model "m"; allowed models: a, b',
      'no agent in queue "q" allows model "m"; allowed models: none',
      "after task a, b was closed",
      "prepare failed: boom",
      "check failed 3 times: boom",
      "check failed 1 times: checks failed",
      "checks run again",
      "checks changed, run again",
      "checks failed",
      "the checks failed",
      "review is clean",
      "review gave no findings",
      "review found major problems 2 times",
      "review could not be opened",
      "the review was closed",
      "the review stopped",
      "review failed: boom",
      "review failed: the review stopped",
      "changes files only the person accepts: one.txt",
      "could not accept after review: boom",
      "merge failed: boom",
      'worker node "linux" does not answer',
      'worker node "linux" could not take the content',
      "the agent stopped (timeout): the command (x) exited 1",
      "code failed: stopped",
      "package failed: the command exited 1",
      "package failed: prepare failed: boom",
      "code changed files",
      "package changed files: a.txt, b.txt",
      "code could not be opened",
      "code was closed",
      "the plan was closed",
    ];
    for (const reason of reasons) expect(taskReasonLine(reason).code, reason).not.toBe("text");
  });
});

describe("the codes and data of the server's lines in chats", () => {
  test("every server line has a code with its data and the same English text", () => {
    expect(noteLine("Accepted after review r1.")).toEqual({
      code: "accepted-after-review",
      text: "Accepted after review r1.",
      id: "r1",
    });
    expect(noteLine("Applied: memory file topics/tea.md.")).toEqual({
      code: "proposal-applied",
      text: "Applied: memory file topics/tea.md.",
      detail: "memory file topics/tea.md",
    });
    expect(noteLine("Not applied: memory file topics/tea.md.")).toEqual({
      code: "proposal-declined",
      text: "Not applied: memory file topics/tea.md.",
      detail: "memory file topics/tea.md",
    });
    expect(noteLine("Not applied: the server started again before an answer.")).toEqual({
      code: "proposal-expired",
      text: "Not applied: the server started again before an answer.",
    });
    expect(noteLine("Not applied: memory file topics/tea.md changed after it was proposed.")).toEqual({
      code: "proposal-out-of-date",
      text: "Not applied: memory file topics/tea.md changed after it was proposed.",
      detail: "memory file topics/tea.md",
    });
    expect(noteLine("Added: project tkrs (/tmp/tkrs). .operad/project.json is a new file in that repository and nothing is committed there.")).toEqual({
      code: "project-added-new",
      text: "Added: project tkrs (/tmp/tkrs). .operad/project.json is a new file in that repository and nothing is committed there.",
      id: "tkrs",
      path: "/tmp/tkrs",
    });
    expect(noteLine("Added: project tkrs (/tmp/tkrs). Its own .operad/project.json was kept as it was.")).toEqual({
      code: "project-added-kept",
      text: "Added: project tkrs (/tmp/tkrs). Its own .operad/project.json was kept as it was.",
      id: "tkrs",
      path: "/tmp/tkrs",
    });
    expect(noteLine("Removed: project tkrs. The folder /tmp/tkrs stays.")).toEqual({
      code: "project-removed",
      text: "Removed: project tkrs. The folder /tmp/tkrs stays.",
      id: "tkrs",
      path: "/tmp/tkrs",
    });
    expect(noteLine("Not added: /tmp/tkrs.")).toEqual({ code: "project-not-added", text: "Not added: /tmp/tkrs.", path: "/tmp/tkrs" });
    expect(noteLine("Not removed: tkrs.")).toEqual({ code: "project-not-removed", text: "Not removed: tkrs.", id: "tkrs" });
    expect(noteLine("Not done: the server started again before an answer.")).toEqual({
      code: "project-not-done",
      text: "Not done: the server started again before an answer.",
    });
    expect(noteLine("Not added: /tmp/tkrs changed. Ask again if the person still wants it.")).toEqual({
      code: "project-not-added-changed",
      text: "Not added: /tmp/tkrs changed. Ask again if the person still wants it.",
      detail: "/tmp/tkrs changed",
    });
    expect(noteLine("Not removed: tkrs changed. Ask again if the person still wants it.")).toEqual({
      code: "project-not-removed-changed",
      text: "Not removed: tkrs changed. Ask again if the person still wants it.",
      detail: "tkrs changed",
    });
    expect(noteLine("Not added: /tmp/tkrs. The person wrote: \"later\"")).toEqual({
      code: "project-not-added",
      text: "Not added: /tmp/tkrs. The person wrote: \"later\"",
      path: "/tmp/tkrs",
      personWrote: "\"later\"",
    });
    expect(noteLine("Added: tool server \"files\".")).toEqual({ code: "tool-server-added", text: "Added: tool server \"files\".", toolServer: "files" });
    expect(noteLine("Not added: tool server \"files\".")).toEqual({ code: "tool-server-not-added", text: "Not added: tool server \"files\".", toolServer: "files" });
    expect(noteLine("Not added: tool server \"files\": boom")).toEqual({
      code: "tool-server-not-added-reason",
      text: "Not added: tool server \"files\": boom",
      toolServer: "files",
      reason: "boom",
    });
    expect(noteLine("Not added: the server started again before an answer.")).toEqual({
      code: "tool-server-not-added-restarted",
      text: "Not added: the server started again before an answer.",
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

  test("every server chat line the code writes has a code other than text", () => {
    const lines = [
      "Review started: reading the recent chats.",
      "Review failed: boom.",
      "Review ended: 2 proposals.",
      "Review ended: nothing to propose.",
      "Review ended: 1 proposal; 1 expired line removed.",
      "Accepted after review r1.",
      "Accepted by the person, relayed by lead.",
      "Merged into main.",
      "Merged into main without passing its checks.",
      "Tool servers of other makers are off: they could not be looked at.",
      'Tool server "files" is off: it could not be started.',
      "Changed without a proposal: a.md.",
      "Changed without a proposal: a.md (task t7).",
      "Changed .operad/project.json.",
      "Did not change .operad/project.json.",
      "Did not change .operad/project.json: the file changed after the proposal.",
      "nothing to do",
      "The work tree was kept because it has uncommitted changes.",
      "Applied: memory file topics/tea.md.",
      "Not applied: memory file topics/tea.md.",
      "Not applied: the server started again before an answer.",
      "Not applied: memory file topics/tea.md changed after it was proposed.",
      "Added: project tkrs (/tmp/tkrs). .operad/project.json is a new file in that repository and nothing is committed there.",
      "Added: project tkrs (/tmp/tkrs). Its own .operad/project.json was kept as it was.",
      "Removed: project tkrs. The folder /tmp/tkrs stays.",
      "Not added: /tmp/tkrs.",
      "Not removed: tkrs.",
      "Not done: the server started again before an answer.",
      "Not added: /tmp/tkrs changed. Ask again if the person still wants it.",
      "Not removed: tkrs changed. Ask again if the person still wants it.",
      'Added: tool server "files".',
      'Not added: tool server "files".',
      'Not added: tool server "files": boom',
      "Not added: the server started again before an answer.",
    ];
    for (const text of lines) expect(noteLine(text).code, text).not.toBe("text");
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
