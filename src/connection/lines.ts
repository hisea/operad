/**
 * The lines the server shows a person, as a code with its data and the English
 * text kept for older clients and MCP. The server's stored task reasons and
 * chat notes stay English strings; the HTTP answers carry the same line as a
 * ServerLine beside each one (ADR 0002 D2).
 */

export interface ServerLine {
  readonly code: string;
  readonly text: string;
  readonly queue?: string;
  readonly agent?: string;
  readonly model?: string;
  readonly models?: readonly string[];
  readonly tasks?: readonly string[];
  readonly files?: readonly string[];
  readonly holders?: readonly string[];
  readonly times?: number;
  readonly at?: number;
  readonly used?: number;
  readonly limit?: number;
  readonly detail?: string;
  readonly id?: string;
  readonly kind?: string;
  readonly branch?: string;
  readonly node?: string;
  readonly paths?: readonly string[];
  readonly proposals?: number;
  readonly expired?: number;
  readonly toolServer?: string;
  readonly reason?: string;
  readonly session?: string;
  readonly restarted?: boolean;
  readonly path?: string;
  readonly personWrote?: string;
}

function line(code: string, text: string, extra: Omit<ServerLine, "code" | "text"> = {}): ServerLine {
  return { code, text, ...extra };
}

const list = (text: string): readonly string[] =>
  text === "" || text === "none" ? [] : text.split(", ");

/** The waiting reason of a task as a line a person reads. */
export function taskReasonLine(reason: string): ServerLine {
  switch (reason) {
    case "waiting for acceptance":
      return line("waiting-for-acceptance", reason);
    case "waiting for confirmation":
      return line("waiting-for-confirmation", reason);
    case "paused":
      return line("paused", reason);
    case "waiting to merge":
      return line("waiting-to-merge", reason);
    case "review is clean":
      return line("review-is-clean", reason);
    case "review gave no findings":
      return line("review-gave-no-findings", reason);
    case "review could not be opened":
      return line("review-could-not-be-opened", reason);
    case "the review was closed":
      return line("review-was-closed", reason);
    case "the review stopped":
      return line("review-stopped", reason);
    case "checks run again":
      return line("checks-run-again", reason);
    case "checks changed, run again":
      return line("checks-changed-run-again", reason);
    case "checks failed":
    case "the checks failed":
      return line("checks-failed", reason);
  }
  const matched = (pattern: RegExp): RegExpExecArray | undefined => pattern.exec(reason) ?? undefined;
  let found = matched(/^waiting for tasks: ([\s\S]*)$/);
  if (found !== undefined) return line("waiting-for-tasks", reason, { tasks: list(found[1] ?? "") });
  found = matched(/^project "(.*)" is not served$/);
  if (found !== undefined) return line("project-not-served", reason, { id: found[1] ?? "" });
  found = matched(/^skipped (\d+) times, next at (\d+)$/);
  if (found !== undefined) {
    return line("skipped-times-next-at", reason, { times: Number(found[1]), at: Number(found[2]) });
  }
  found = matched(/^next at (\d+)$/);
  if (found !== undefined) return line("next-at", reason, { at: Number(found[1]) });
  found = matched(/^starts at (\d+)$/);
  if (found !== undefined) return line("starts-at", reason, { at: Number(found[1]) });
  found = matched(/^waiting for a place in queue "(.*)"$/);
  if (found !== undefined) return line("waiting-for-place", reason, { queue: found[1] ?? "" });
  found = matched(/^queue "(.*)" is full$/);
  if (found !== undefined) return line("queue-full", reason, { queue: found[1] ?? "" });
  found = matched(/^queue "(.*)" has no agents$/);
  if (found !== undefined) return line("queue-has-no-agents", reason, { queue: found[1] ?? "" });
  found = matched(/^queue "(.*)" has no settings$/);
  if (found !== undefined) return line("queue-has-no-settings", reason, { queue: found[1] ?? "" });
  found = matched(/^queue "(.*)" is not in the project settings$/);
  if (found !== undefined) return line("queue-not-in-settings", reason, { queue: found[1] ?? "" });
  found = matched(/^queue "(.*)" names worker node "([^"]*)", which the home does not know$/);
  if (found !== undefined) {
    return line("queue-names-unknown-node", reason, { queue: found[1] ?? "", node: found[2] ?? "" });
  }
  found = matched(/^waiting for an agent in queue "(.*)": waiting for (.*): (\d+) of (\d+) sessions? in use(?: \(running: (.*)\))?$/);
  if (found !== undefined) {
    return line("waiting-for-agent", reason, {
      queue: found[1] ?? "",
      agent: found[2] ?? "",
      used: Number(found[3]),
      limit: Number(found[4]),
      holders: list(found[5] ?? ""),
    });
  }
  found = matched(/^no agent in queue "(.*)" allows model "(.*)"; allowed models: (.*)$/);
  if (found !== undefined) {
    return line("no-agent-for-model", reason, {
      queue: found[1] ?? "",
      model: found[2] ?? "",
      models: list(found[3] ?? ""),
    });
  }
  found = matched(/^after task ([\s\S]*) was closed$/);
  if (found !== undefined) return line("after-task-closed", reason, { tasks: list(found[1] ?? "") });
  found = matched(/^waiting for review: ([\s\S]*)$/);
  if (found !== undefined) return line("review-waits", reason, { detail: found[1] ?? "" });
  found = matched(/^prepare failed: ([\s\S]*)$/);
  if (found !== undefined) return line("prepare-failed", reason, { detail: found[1] ?? "" });
  found = matched(/^check failed (\d+) times: ([\s\S]*)$/);
  if (found !== undefined) {
    return line("check-failed", reason, { times: Number(found[1]), detail: found[2] ?? "" });
  }
  found = matched(/^review found major problems (\d+) times$/);
  if (found !== undefined) return line("review-found-major-problems", reason, { times: Number(found[1]) });
  found = matched(/^changes files only the person accepts: ([\s\S]*)$/);
  if (found !== undefined) return line("changes-files-only-person-accepts", reason, { files: list(found[1] ?? "") });
  found = matched(/^could not accept after review: ([\s\S]*)$/);
  if (found !== undefined) return line("could-not-accept-after-review", reason, { detail: found[1] ?? "" });
  found = matched(/^review failed: ([\s\S]*)$/);
  if (found !== undefined) return line("review-failed", reason, { detail: found[1] ?? "" });
  found = matched(/^merge failed: ([\s\S]*)$/);
  if (found !== undefined) return line("merge-failed", reason, { detail: found[1] ?? "" });
  found = matched(/^step failed: ([\s\S]*)$/);
  if (found !== undefined) return line("step-failed", reason, { detail: found[1] ?? "" });
  found = matched(/^worker node "(.*)" does not answer$/);
  if (found !== undefined) return line("worker-node-does-not-answer", reason, { node: found[1] ?? "" });
  found = matched(/^worker node "(.*)" could not take the content$/);
  if (found !== undefined) return line("worker-node-could-not-take", reason, { node: found[1] ?? "" });
  found = matched(/^the agent stopped \(([^)]*)\)([\s\S]*)$/);
  if (found !== undefined) return line("agent-stopped", reason, { detail: `${found[1] ?? ""}${found[2] ?? ""}` });
  found = matched(/^(.*) could not be opened$/);
  if (found !== undefined) return line("link-could-not-be-opened", reason, { kind: found[1] ?? "" });
  found = matched(/^(.*) changed files: ([\s\S]*)$/);
  if (found !== undefined) {
    return line("link-changed-files", reason, { kind: found[1] ?? "", files: list(found[2] ?? "") });
  }
  found = matched(/^(.*) changed files$/);
  if (found !== undefined) return line("link-changed-files", reason, { kind: found[1] ?? "" });
  found = matched(/^(.*) failed: ([\s\S]*)$/);
  if (found !== undefined) return line("link-failed", reason, { kind: found[1] ?? "", detail: found[2] ?? "" });
  found = matched(/^(?:the )?(.*) was closed$/);
  if (found !== undefined) return line("link-closed", reason, { kind: found[1] ?? "" });
  return line("text", reason);
}

/** A chat note or server line as a line a person reads. /*/
export function noteLine(text: string): ServerLine {
  if (text === "Review started: reading the recent chats.") return line("bot-review-started", text);
  if (text === "nothing to do") return line("nothing-to-do", text);
  if (text === "The work tree was kept because it has uncommitted changes.") return line("work-tree-kept", text);
  const run = (pattern: RegExp, value: string): RegExpExecArray | undefined => pattern.exec(value) ?? undefined;
  let found = run(/^Review failed: ([\s\S]*)\.$/, text);
  if (found !== undefined) return line("bot-review-failed", text, { detail: found[1] ?? "" });
  found = run(/^Review ended: (\d+) proposal(?:s)?(?:; (\d+) expired lines? removed)?\.$/, text);
  if (found !== undefined) {
    return line("bot-review-ended", text, {
      proposals: Number(found[1]),
      expired: Number(found[2] ?? "0"),
    });
  }
  found = run(/^Review ended: nothing to propose(?:; (\d+) expired lines? removed)?\.$/, text);
  if (found !== undefined) {
    return line("bot-review-ended", text, { proposals: 0, expired: Number(found[1] ?? "0") });
  }
  found = run(/^Accepted after review (.*)\.$/, text);
  if (found !== undefined) return line("accepted-after-review", text, { id: found[1] ?? "" });
  found = run(/^Accepted by the person, relayed by (.*)\.$/, text);
  if (found !== undefined) return line("accepted-by-relayed", text, { session: found[1] ?? "" });
  found = run(/^Merged into (.*) without passing its checks\.$/, text);
  if (found !== undefined) return line("merged-unchecked", text, { branch: found[1] ?? "" });
  found = run(/^Merged into (.*)\.$/, text);
  if (found !== undefined) return line("merged-into", text, { branch: found[1] ?? "" });
  found = run(/^Tool servers of other makers are off: ([\s\S]*)\.$/, text);
  if (found !== undefined) return line("tool-servers-off", text, { reason: found[1] ?? "" });
  found = run(/^Tool server "(.*)" is off: ([\s\S]*)\.$/, text);
  if (found !== undefined) {
    return line("tool-server-off", text, { toolServer: found[1] ?? "", reason: found[2] ?? "" });
  }
  if (text === "Not applied: the server started again before an answer.") return line("proposal-expired", text);
  found = run(/^Not applied: ([\s\S]*) changed after it was proposed\.$/, text);
  if (found !== undefined) return line("proposal-out-of-date", text, { detail: found[1] ?? "" });
  found = run(/^Applied: ([\s\S]*)\.$/, text);
  if (found !== undefined) return line("proposal-applied", text, { detail: found[1] ?? "" });
  found = run(/^Not applied: ([\s\S]*)\.$/, text);
  if (found !== undefined) return line("proposal-declined", text, { detail: found[1] ?? "" });
  if (text === "Not done: the server started again before an answer.") return line("project-not-done", text);
  if (text === "Not added: the server started again before an answer.") return line("tool-server-not-added-restarted", text);
  found = run(/^Added: tool server "(.*)"\.$/, text);
  if (found !== undefined) return line("tool-server-added", text, { toolServer: found[1] ?? "" });
  found = run(/^Not added: tool server "(.*)": ([\s\S]*)$/, text);
  if (found !== undefined) {
    return line("tool-server-not-added-reason", text, { toolServer: found[1] ?? "", reason: found[2] ?? "" });
  }
  found = run(/^Not added: tool server "(.*)"\.$/, text);
  if (found !== undefined) return line("tool-server-not-added", text, { toolServer: found[1] ?? "" });
  const wrote = run(/^([\s\S]*) The person wrote: (".*")$/, text);
  const projectCore = wrote === undefined ? text : (wrote[1] ?? "");
  const personWrote = wrote === undefined ? undefined : (wrote[2] ?? "");
  const projectLine = (code: string, extra: Omit<Parameters<typeof line>[2] & object, never> = {}) =>
    line(code, text, { ...extra, ...(personWrote === undefined ? {} : { personWrote }) });
  found = run(/^Added: project (.*?) \((.*)\)\. \.operad\/project\.json is a new file in that repository and nothing is committed there\.$/, projectCore);
  if (found !== undefined) return projectLine("project-added-new", { id: found[1] ?? "", path: found[2] ?? "" });
  found = run(/^Added: project (.*?) \((.*)\)\. Its own \.operad\/project\.json was kept as it was\.$/, projectCore);
  if (found !== undefined) return projectLine("project-added-kept", { id: found[1] ?? "", path: found[2] ?? "" });
  found = run(/^Removed: project (.*)\. The folder (.*) stays\.$/, projectCore);
  if (found !== undefined) return projectLine("project-removed", { id: found[1] ?? "", path: found[2] ?? "" });
  found = run(/^Not added: (.*)\. Ask again if the person still wants it\.$/, projectCore);
  if (found !== undefined) return projectLine("project-not-added-changed", { detail: found[1] ?? "" });
  found = run(/^Not removed: (.*)\. Ask again if the person still wants it\.$/, projectCore);
  if (found !== undefined) return projectLine("project-not-removed-changed", { detail: found[1] ?? "" });
  found = run(/^Not removed: (.*)\.$/, projectCore);
  if (found !== undefined) return projectLine("project-not-removed", { id: found[1] ?? "" });
  found = run(/^Not added: (.*)\.$/, projectCore);
  if (found !== undefined) return projectLine("project-not-added", { path: found[1] ?? "" });
  found = run(/^Changed without a proposal: ([\s\S]*)\.$/, text);
  if (found !== undefined) {
    let paths = found[1] ?? "";
    let task: string | undefined;
    const suffix = run(/^(.*) \(task ([^)]+)\)$/, paths);
    if (suffix !== undefined) {
      paths = suffix[1] ?? "";
      task = suffix[2] ?? "";
    }
    return line("changed-without-proposal", text, {
      paths: list(paths),
      ...(task === undefined ? {} : { detail: task }),
    });
  }
  if (/^(?:Changed|Did not change) /.test(text)) {
    const restarted = text.endsWith(" The server had started again.");
    const core = restarted ? text.slice(0, -" The server had started again.".length) : text;
    found = run(/^Changed (.*)\.$/, core);
    if (found !== undefined) {
      return line("settings-changed", text, { detail: found[1] ?? "", restarted });
    }
    found = run(/^Did not change (.*): the file changed after the proposal\.$/, core);
    if (found !== undefined) {
      return line("settings-out-of-date", text, { detail: found[1] ?? "", restarted });
    }
    found = run(/^Did not change (.*)\.$/, core);
    if (found !== undefined) {
      return line("settings-declined", text, { detail: found[1] ?? "", restarted });
    }
  }
  return line("text", text);
}
