/**
 * The reason a task shows while it waits for the person: at a person link it
 * names the link, and when a chain ends or a task with no chain waits to be
 * accepted it says so (docs/backlog/task-kinds.md, rule 6; ADR 0002 D2).
 */

/** The reason of a task that waits for the person to accept it. */
export const WAITING_FOR_ACCEPTANCE = "waiting for you to accept the task";

/** The reason of a task whose review ended without findings the server can read. */
export const REVIEW_UNREADABLE = "the review's answer could not be read";

/** A stored reason in today's words: tasks stored before a reason was renamed keep the old text. */
export function currentReason(reason: string): string {
  return reason === "review gave no findings" ? REVIEW_UNREADABLE : reason;
}

/** The four built-in kinds, by the names a person sees. */
const BUILTIN_KIND_NAMES: Readonly<Record<string, string>> = {
  code: "Code",
  check: "Checks",
  review: "Review",
  merge: "Merge",
};

/** The reason of a task that waits at a person link of this kind. */
export function waitingForApproval(kind: string): string {
  return `waiting for you to approve the ${BUILTIN_KIND_NAMES[kind] ?? kind} link`;
}

const WAITING_FOR_APPROVAL_PREFIX = "waiting for you to approve the ";
const WAITING_FOR_APPROVAL_SUFFIX = " link";

/** The kind a waiting-for-approval reason names, or undefined when the reason is not one. */
export function waitingApprovalKind(reason: string): string | undefined {
  if (!reason.startsWith(WAITING_FOR_APPROVAL_PREFIX) || !reason.endsWith(WAITING_FOR_APPROVAL_SUFFIX)) return undefined;
  const kind = reason.slice(WAITING_FOR_APPROVAL_PREFIX.length, -WAITING_FOR_APPROVAL_SUFFIX.length);
  return kind.length === 0 ? undefined : kind;
}

/**
 * Whether a reason is one a task has while it waits for the person. The old
 * phrase stays recognized for tasks stored before it was replaced.
 */
export function isWaitingReason(reason: string | undefined): boolean {
  return (
    reason === WAITING_FOR_ACCEPTANCE ||
    reason === "waiting for acceptance" ||
    (reason !== undefined && waitingApprovalKind(reason) !== undefined)
  );
}
