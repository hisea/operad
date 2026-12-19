// A task's id outside a chat: a small pill (boards TaskId, TaskIdDark; owner,
// 2026-12-19). A click copies the full id and a check mark stands before it for
// a second. The pill is the same everywhere an id stands outside a chat's text;
// the id chip of a chat keeps its steps and is not this.
import { cleanup, Clipboard, Image, signal, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { JSX } from "nsh/types";
import { svgColor } from "../src/logic/icons";
import { copyId, copyLabel, copyMark, idFits, lineParts } from "../src/logic/taskid";
import { WORDS } from "../src/logic/words";

/** The board's check mark: 2.4 line on the 24 grid, shown at 12. */
function checkSource(color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${svgColor(color)}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
/**
 * The pill. `line` is the one inside a line of text (18px high, the board's
 * Project), else 20px. `inRow` is a pill inside a row that is itself a button:
 * the pill takes the click and the row does not hear it, and the pill is not a
 * Tab stop, so moving through a list stays one step per row. With `room` (a row, the
 * table) the check mark's room is kept beside the pill, so what stands next to
 * it never moves; in a bar the pill grows as the board draws it.
 */
export function TaskId(props: { readonly id: string; readonly testID?: string; readonly line?: boolean; readonly inRow?: boolean; readonly room?: boolean }) {
  const copied = signal(false);
  const mark = copyMark(
    { set: (run, ms) => setTimeout(run, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
    (shown) => copied.set(shown),
  );
  cleanup(() => mark.hide());
  const copy = (): void => {
    void copyId(props.id, (text) => Clipboard.writeText(text), mark);
  };
  const high = props.line === true ? "h-[18px]" : "h-5";
  return (
    <View class="shrink-0 flex-row items-center">
      <BaseButton
        testID={props.testID ?? `id:${props.id}`}
        accessibilityLabel={copyLabel(WORDS.copy, props.id)}
        focusable={props.inRow === true ? false : true}
        onPress={copy}
        class={`group ${high} flex-row items-center gap-1 rounded-[5px] bg-ink/6 px-1.5 hover:bg-ink/11 focus-visible:ring-2 focus-visible:ring-now`}
      >
        {() => (copied() ? <Image testID={`copied:${props.id}`} src={checkSource(token("ok"))} class="size-3" /> : null)}
        {() => (
          <Text class={`font-mono text-xs ${props.line === true ? "leading-[18px]" : "leading-5"} ${copied() ? "text-ok" : "text-mid group-hover:text-ink"}`}>
            {props.id}
          </Text>
        )}
      </BaseButton>
      {props.room === true ? <View>{() => <View class={copied() ? "w-0" : "w-4"} />}</View> : null}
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
      class={`${props.tall === true ? "h-5" : "h-[18px]"} w-full flex-row items-center overflow-hidden`}
      onLayout={({ bounds }) => width.set(bounds.size.width)}
    >
      {parts.map((part, at) =>
        "id" in part ? (
          <View onLayout={({ bounds }) => (bounds.size.width > 0 ? natural[at]?.set(bounds.size.width) : undefined)}>
            {() => {
              const fit = fits()[idParts.indexOf(at)];
              return (
                <View class={fit === "none" ? "hidden" : fit === "pending" ? "invisible" : ""}>
                  <TaskId id={part.id} line={props.tall !== true} room inRow={props.inRow === true} />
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
