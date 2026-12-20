/**
 * The icon that starts every task row (the raised look's boards, `Tasks`,
 * `TasksDark`, `Chain`): which of the drawings a task gets, and its
 * color, from its state and step. Pure; the views draw the icon by name
 * (`STATE_ICONS` in ./icons.ts) in the color's theme token.
 *
 * The board draws ten: working (half filled, `step`), running checks (three
 * quarters filled, `step`), in review (a magnifier, `step`), queued and
 * waiting (a dashed ring, `weak`), queued (a ring, `weak`), a link not
 * reached yet (a ring, `faint`), pending (an exclamation mark in a disc,
 * `warn`), checks failed (a cross in a disc, `err`), done (a check in a disc,
 * `ink`) and asks a question (a question mark in a disc, `warn`). A paused
 * scheduled task has the board's two bars (`weak`), drawn in the same grid and
 * stroke; no task of a list is in that state. The
 * eleventh, merging (two lines joining into one arrow pointing up, `step`), comes
 * from the old operad's "integrating"; the owner's word, no board draws it.
 */
import type { TaskSummary } from "../api/operad-api";
import type { StateIconName } from "./icons";
import type { ColorToken } from "./theme";

export type { StateIconName };

export const STATE_ICON_NAMES: readonly StateIconName[] = [
  "state-working",
  "state-merging",
  "state-checking",
  "state-reviewing",
  "state-waiting",
  "state-queued",
  "state-later",
  "state-pending",
  "state-failed",
  "state-done",
  "state-asking",
  "state-paused",
];

/** A task's icon: the drawing and the theme color it is drawn in (its disc's cut-out glyph is always `sheet`). */
export interface StateIcon {
  readonly name: StateIconName;
  readonly color: ColorToken;
}

const COLOR: Readonly<Record<StateIconName, ColorToken>> = {
  "state-working": "step",
  "state-merging": "step",
  "state-checking": "step",
  "state-reviewing": "step",
  "state-waiting": "weak",
  "state-queued": "weak",
  "state-later": "faint",
  "state-pending": "warn",
  "state-failed": "err",
  "state-done": "ink",
  "state-asking": "warn",
  "state-paused": "weak",
};

const icon = (name: StateIconName): StateIcon => ({ name, color: COLOR[name] });

/** One of the drawings in its color, for a link of a chain. */
export const namedStateIcon = icon;

/**
 * The icon of a task. `checksFailed` is a pending task whose latest check
 * failed; `asking` a working task with a question open for the person. The
 * server's states are queued (waiting when it gives a reason, else a plain
 * ring), working (by its step: merging, checking and reviewing have their
 * own), pending, done, and closed. A merge waiting for its check keeps the
 * merging icon. The board has no drawing for closed: it takes the faint
 * ring, the quietest.
 */
export function stateIcon(
  task: Pick<TaskSummary, "state" | "step" | "reason">,
  options: { readonly checksFailed?: boolean; readonly asking?: boolean; readonly paused?: boolean } = {},
): StateIcon {
  if (options.paused === true) return icon("state-paused");
  switch (task.state) {
    case "queued":
      return icon(task.reason === undefined || task.reason === "" ? "state-queued" : "state-waiting");
    case "working":
      if (options.asking === true) return icon("state-asking");
      if (task.step === "merge") return icon("state-merging");
      if (task.step === "check") return icon("state-checking");
      if (task.step === "review") return icon("state-reviewing");
      return icon("state-working");
    case "pending":
      return icon(options.checksFailed === true ? "state-failed" : "state-pending");
    case "done":
      return icon("state-done");
    case "closed":
      return icon("state-later");
  }
}
