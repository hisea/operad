// A task's id outside a chat: a small pill (boards TaskId, TaskIdDark; owner,
// 2026-12-19). A click copies the full id and a check mark stands before it for
// a second. The pill is the same everywhere an id stands outside a chat's text;
// the id chip of a chat keeps its steps and is not this.
import { cleanup, Clipboard, Image, signal, Text, token, View, type Signal } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { JSX } from "nsh/types";
import { checkMarkSource, copyId, type CopyMark, copyLabel, copyMark, idFits, lineParts } from "../src/logic/taskid";
import { codeStyle } from "./typeface";
import { WORDS } from "../src/logic/words";

export const TIMERS = { set: (run: () => void, ms: number) => setTimeout(run, ms), clear: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
const standing = new Map<string, { readonly copied: Signal<boolean>; readonly mark: CopyMark }>();

/** The mark of one pill: its own, or (with a slot) the one standing for that place and id, which is dropped when its second is over. */
function markState(key: string | undefined): { readonly copied: Signal<boolean>; readonly mark: CopyMark } {
  const kept = key === undefined ? undefined : standing.get(key);
  if (kept !== undefined) return kept;
  const copied = signal(false);
  const mark = copyMark(TIMERS, (shown) => {
    copied.set(shown);
    if (!shown && key !== undefined) standing.delete(key);
  });
  const made = { copied, mark };
  if (key !== undefined) standing.set(key, made);
  return made;
}

/**
 * The pill. `line` is the one inside a line of text (18px high, the board's
 * Project), else 20px. `inRow` is a pill inside a row that is itself a button:
 * the pill takes the click and the row does not hear it, and the pill is not a
 * Tab stop, so moving through a list stays one step per row. With `room` (a row, the
 * table) the check mark's room is kept beside the pill, so what stands next to
 * it never moves; in a bar the pill grows as the board draws it.
 */
export function TaskId(props: {
  readonly id: string;
  /** What is drawn when it is not the whole id (a long host name); the copy and its label always have the whole id. */
  readonly shown?: string;
  readonly testID?: string;
  readonly line?: boolean;
  readonly inRow?: boolean;
  readonly room?: boolean;
  /** Where the pill stands (a row's key): a list that is read again rebuilds its rows, and the mark of this id in this place goes on to stand the rest of its second in the new pill, and in no other. */
  readonly slot?: string;
}) {
  const key = props.slot === undefined ? undefined : `${props.slot}|${props.id}`;
  const { copied, mark } = markState(key);
  if (key === undefined) cleanup(() => mark.hide());
  const copy = (): void => {
    // A mark dropped when an earlier second ended is stood again for this copy, so a list read again keeps it.
    if (key !== undefined) standing.set(key, { copied, mark });
    void copyId(props.id, (text) => Clipboard.writeText(text), mark);
  };
  const high = props.line === true ? "h-[calc(var(--u)*18)]" : "h-[calc(var(--u)*20)]";
  return (
    <View class="shrink-0 flex-row items-center">
      <BaseButton
        testID={props.testID ?? `id:${props.id}`}
        accessibilityLabel={copyLabel(WORDS.copy, props.id)}
        focusable={props.inRow === true ? false : true}
        onPress={copy}
        class={`group ${high} flex-row items-center gap-[calc(var(--u)*4)] rounded-[calc(var(--u)*5)] bg-ink/6 px-[calc(var(--u)*6)] hover:bg-ink/11 focus-visible:ring-2 focus-visible:ring-now`}
      >
        {() => (copied() ? <Image testID={`copied:${props.id}`} src={checkMarkSource(token("ok"))} class="size-[calc(var(--u)*12)]" /> : null)}
        {() => (
          <Text style={codeStyle()} class={`font-mono text-(length:--fs-code-12) ${props.line === true ? "leading-[calc(var(--u)*18)]" : "leading-[calc(var(--u)*20)]"} ${copied() ? "text-ink" : "text-mid group-hover:text-ink"}`}>
            {props.shown ?? props.id}
          </Text>
        )}
      </BaseButton>
      {props.room === true ? <View>{() => <View class={copied() ? "w-0" : "w-[calc(var(--u)*16)]"} />}</View> : null}
    </View>
  );
}

/**
 * A line of text with the ids in it as pills. The words before and after are
 * cut with an ellipsis first; a pill is never cut: it keeps its width, and one
 * that would not fit with the check mark's room takes no width (`hidden`), so the words use it and end in an
 * ellipsis. Whether one fits is worked out from widths measured once (`idFits`), never from what is drawn now.
 */
export function IdLine(props: {
  readonly line: string;
  readonly class?: string;
  readonly inRow?: boolean;
  readonly testID?: string;
  /** Where the line stands (see `TaskId`'s slot); each id in it takes its place in the line too. */
  readonly slot?: string;
  /** A 20px line, its pills 20px high (else 18px). */
  readonly tall?: boolean;
}): JSX.Element {
  const parts = lineParts(props.line);
  if (!parts.some((part) => "id" in part)) {
    return (
      <Text {...(props.testID === undefined ? {} : { testID: props.testID })} class={props.class ?? ""}>
        {props.line}
      </Text>
    );
  }
  const width = signal(0);
  // The width of each pill with its check mark's room, kept once measured: whether an id fits never depends on whether it is drawn.
  const natural = parts.map(() => signal(0));
  const idParts = parts.flatMap((part, at) => ("id" in part ? [at] : []));
  const fits = () =>
    idFits(
      idParts.map((at) => natural[at]?.() ?? 0),
      width(),
    );
  return (
    <View
      {...(props.testID === undefined ? {} : { testID: props.testID })}
      class={`${props.tall === true ? "h-[calc(var(--u)*20)]" : "h-[calc(var(--u)*18)]"} w-full flex-row items-center overflow-hidden`}
      onLayout={({ bounds }) => width.set(bounds.size.width)}
    >
      {parts.map((part, at) =>
        "id" in part ? (
          <View onLayout={({ bounds }) => (bounds.size.width > 0 ? natural[at]?.set(bounds.size.width) : undefined)}>
            {() => {
              const fit = fits()[idParts.indexOf(at)];
              return (
                <View class={fit === "none" ? "hidden" : fit === "pending" ? "invisible" : ""}>
                  <TaskId id={part.id} line={props.tall !== true} room inRow={props.inRow === true} {...(props.slot === undefined ? {} : { slot: `${props.slot}#${at}` })} />
                </View>
              );
            }}
          </View>
        ) : (
          <Text class={`min-w-0 shrink ${props.class ?? ""} line-clamp-1`}>{part.text}</Text>
        ),
      )}
    </View>
  );
}
