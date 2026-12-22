// A task's chain on the raised look's boards `Chain` and `ChainTask`: the links
// of an opened row of the Tasks page, and in the opened task the list of its
// links and what shows the chosen one when no chat does: the output of its
// commands, what the person is asked to approve, or a review's findings. What
// each link shows is decided in ../src/logic/chain.ts.
import { cleanup, computed, effect, Image, type JSX, Scroll, signal, Text, token, untracked, View } from "nsh";
import { FILL, openClose, revealed } from "./motion";
import { Button as BaseButton, Tab, Tabs } from "nsh/base";
import type { ScrollRef, StyleProp, ViewRef, ViewStyle } from "nsh/types";
import type { ApprovalAsked, OperadClient, TaskDetail, TaskLink, TaskSummary } from "../src/api/operad-api";
import { chainRowLinks, imageSource, kindName, imageType, linkRecord, type LinkPill, RUNS_SHOWN, stripFade } from "../src/logic/chain";
import { formatMessageTime } from "../src/logic/chatpage";
import type { StateIcon } from "../src/logic/stateicon";
import { WORDS } from "../src/logic/words";
import { messageOf } from "../src/logic/host";
import { iconSource } from "../src/logic/icons";
import { Markdown } from "./chat";
import { LogTail } from "./pages";
import type { Jumping } from "./jumping";
import { shadow } from "./raised";
import { codeStyle } from "./typeface";
import { TaskId } from "./taskid";
import type { ChipEnv } from "./taskchip";
import { Icon, LoadFailed, pillClass, pillStyle, StateMark } from "./ui";

/** How often the output of running commands is read again. */
const OUTPUT_READ_MS = 1_000;

/** The links under an opened row: each 30px, its icon on one line with the others', its kind, and what happened to it. */
export function ChainRowLinks(props: { readonly task: TaskSummary; readonly now?: () => number; readonly fade?: StyleProp<ViewStyle> }) {
  const readNow = props.now ?? (() => Date.now());
  const links = chainRowLinks(props.task, untracked(() => readNow()));
  // The icons stand under the row's title: past the row's own icon (16px) and the gap after it, which the scale grows.
  return (
    <View testID={`links:${props.task.id}`} style={props.fade} class="pb-[calc(var(--u)*6)] pl-4">
      <View class="pl-[calc(var(--u)*12)]">
        {links.map((link, index) => (
          <View testID={`link-row:${props.task.id}:${index + 1}`} class="min-h-[calc(var(--u)*30)] flex-row items-center gap-[calc(var(--u)*12)]">
            <View class="self-stretch w-4 shrink-0 items-center gap-[calc(var(--u)*2)]">
              <View class={`w-px flex-1 ${index === 0 ? "" : "bg-edge"}`} />
              <StateMark icon={link.icon} />
              <View class={`w-px flex-1 ${index === links.length - 1 ? "" : "bg-edge"}`} />
            </View>
            <Text
              testID={`link-kind:${props.task.id}:${index + 1}`}
              class={`min-w-[calc(var(--u)*56)] shrink-0 text-(length:--fs-ui-13) leading-[18px] font-medium ${link.later ? "text-weak" : "text-ink"}`}
            >
              {kindName(link.kind)}
            </Text>
            <Text
              testID={`link-text:${props.task.id}:${index + 1}`}
              class={`min-w-0 flex-1 text-(length:--fs-ui-13) leading-[18px] tabular-nums line-clamp-1 ${link.failed ? "text-err" : "text-weak"}`}
            >
              {props.task.progress?.[index]?.state === "running" ? () => chainRowLinks(props.task, readNow())[index]?.text ?? "" : link.text}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const DOT: Readonly<Record<"now", string>> = { now: "bg-step" };

/**
 * The links of an opened chain as pills in a well, the shown one raised; a kind still to come is a weak word with no number, a failed
 * run has a cross in `err`. The pills are one tab list: one stop of Tab, the arrows move along it, Home and End go to its ends.
 * In the strip under the toolbar (`strip`) they stand in one line that scrolls sideways, with the shown one in view and a fade over
 * an edge that hides pills.
 */
export function LinkPills(props: {
  readonly pills: () => readonly LinkPill[];
  /** The kind of the shown step. */
  readonly shown: () => string | undefined;
  readonly onChoose: (number: number) => void;
  readonly strip?: boolean;
  /** The well's size, as it is laid out. */
  readonly onSize?: (size: { readonly width: number; readonly height: number }) => void;
}) {
  const strip = props.strip === true;
  // After a press the shown pill is made again; the keyboard focus goes back to it, so the arrows go on.
  let wantFocus = false;
  // The shown pill stays in view: where it stands in the well, how wide the view is, how far it is scrolled.
  let scrollRef: ScrollRef | undefined;
  let offsetX = 0;
  // Where the shown pill stands in the well (to keep it in view). The raised pill under it is nsh's indicator of the tab list, which follows the shown pill natively.
  const shownAt = signal<{ readonly x: number; readonly width: number } | undefined>(undefined);
  const viewWidth = signal(0);
  effect(() => {
    const at = shownAt();
    const view = viewWidth();
    if (at === undefined || view === 0) return;
    const target = at.x < offsetX ? at.x : at.x + at.width > offsetX + view ? at.x + at.width - view : offsetX;
    if (target !== offsetX) scrollRef?.scrollTo({ x: Math.max(0, target), animated: false });
  });
  const wellWidth = signal(0);
  // The edge fades where pills are hidden: when the pills are wider than the strip.
  const fade = computed(() => stripFade(wellWidth(), viewWidth()));
  const makeWell = (): JSX.Element => (
    <Tabs
      testID={strip ? "links:strip" : "links"}
      orientation="horizontal"
      indicatorClass={pillClass("rounded-(--radius-16)", "top-[calc(var(--u)*2)] h-[calc(var(--u)*28)]")}
      indicatorStyle={pillStyle()}
      onLayout={({ bounds }) => {
        wellWidth.set(bounds.size.width);
        props.onSize?.({ width: bounds.size.width, height: bounds.size.height });
      }}
      class="shrink-0 flex-row items-center self-start gap-[calc(var(--u)*2)] rounded-[calc(var(--u)*17)] bg-well p-[calc(var(--u)*2)]"
    >
      {() => {
        const shown = props.shown();
        return props.pills().map((pill) => {
          const { number } = pill;
          if (number === undefined) {
            return (
              <Tab
                testID={`link-later:${pill.kind}`}
                accessibilityLabel={kindName(pill.kind)}
                selected={false}
                disabled
                class="h-[calc(var(--u)*28)] shrink-0 items-center justify-center rounded-(--radius-16) px-[calc(var(--u)*12)] focus-visible:ring-2 focus-visible:ring-now"
              >
                <Text class="text-(length:--fs-ui-13) font-medium text-weak">{kindName(pill.kind)}</Text>
              </Tab>
            );
          }
          const on = shown === pill.kind;
          return (
            <Tab
              testID={`link:${number}`}
              accessibilityLabel={[kindName(pill.kind), ...(pill.count === undefined ? [] : [String(pill.count)]), ...(pill.dot === "failed" ? [WORDS.failed] : [])].join(" ")}
              selected={on}
              ref={(el: ViewRef) => {
                // The shown pill is measured each time it is made, also when it was laid out before: layout speaks only of a change.
                if (on) {
                  void el.measure().then((found) => {
                    if (found === null) return;
                    shownAt.set({ x: found.bounds.origin.x, width: found.bounds.size.width });
                  });
                }
                if (wantFocus && on) {
                  wantFocus = false;
                  el.focus();
                }
              }}
              onPress={() => {
                wantFocus = true;
                props.onChoose(number);
              }}
              style={FILL}
              class={`h-[calc(var(--u)*28)] shrink-0 flex-row items-center gap-[calc(var(--u)*8)] rounded-(--radius-16) px-[calc(var(--u)*12)] focus-visible:ring-2 focus-visible:ring-now ${on ? "" : "hover:bg-ink/3"}`}
            >
              <Text class={`text-(length:--fs-ui-13) font-medium ${on ? "text-ink" : "text-mid"}`}>{kindName(pill.kind)}</Text>
              {pill.count === undefined ? null : <Text testID={`link-count:${number}`} class="text-(length:--fs-ui-13) font-medium tabular-nums text-weak">{String(pill.count)}</Text>}
              {pill.dot === "now" ? <View testID={`link-dot:${number}:now`} class={`size-1.5 rounded-full ${DOT.now}`} /> : null}
              {pill.dot === "failed" ? <Image testID={`link-dot:${number}:failed`} accessibilityLabel={WORDS.failed} src={iconSource("x", token("err"))} class="size-[calc(var(--u)*10)]" /> : null}
            </Tab>
          );
        });
      }}
    </Tabs>
  );
  return (
    <>
      {() => {
        const length = fade();
        return (
          <Scroll
            ref={(el) => {
              scrollRef = el;
            }}
            testID={strip ? "link-strip-scroll" : "links-scroll"}
            horizontal
            fadingEdgeLength={{ start: length, end: length }}
            onScroll={({ offset }) => {
              offsetX = offset.x;
            }}
            onLayout={({ bounds }) => viewWidth.set(bounds.size.width)}
            class="min-w-0 max-w-full shrink self-start"
          >
            {makeWell()}
          </Scroll>
        );
      }}
    </>
  );
}

/** One row of the runs of a step. */
export interface StepRunLine {
  readonly key: string;
  readonly icon: StateIcon;
  /** The id of the run, as a pill; a round has none. */
  readonly id?: string;
  readonly result?: string;
  readonly failed: boolean;
  readonly took?: string;
  readonly at: number;
  /** The shown run, or the latest round: ink at weight 500, and the row that opens and closes the list. */
  readonly current: boolean;
  readonly press: () => void;
}

/**
 * The runs of the shown step under the pills, newest first, each 30 high. Closed: only the shown run, a chevron at its left that opens
 * the others; the latest five stand open, with the line that says how many there are in all.
 */
export function StepRuns(props: {
  readonly lines: () => readonly StepRunLine[];
  readonly open: () => boolean;
  readonly onToggle: () => void;
  readonly agent?: string | undefined;
  /** Where the page the runs are in is scrolled to: a scrolled page keeps its place by scrolling when rows come, so their height does not move. */
  readonly scrollOffset?: () => number;
}) {
  let box: ViewRef | undefined;
  const toggle = (): void => {
    openClose(box, "runs", !props.open(), props.scrollOffset?.() ?? 0);
    props.onToggle();
  };
  return (
    <View testID="runs" ref={(el: ViewRef) => (box = el)} class="flex-col">
      {() => {
        const lines = props.lines();
        const open = props.open();
        const current = lines.find((line) => line.current) ?? lines[0];
        const shown = open ? lines.slice(0, RUNS_SHOWN) : current === undefined ? [] : [current];
        // The rows that come with the opening fade in; the row that was there stays.
        const fade = open ? revealed("runs")?.style : undefined;
        return (
          <>
            {shown.map((line) => {
              const toggles = line === current && lines.length > 1;
              return (
                <BaseButton
                  testID={`run:${line.key}`}
                  accessibilityLabel={line.id ?? line.key}
                  {...(toggles ? { accessibilityState: { expanded: open } } : {})}
                  onPress={toggles ? toggle : line.press}
                  style={line === current ? FILL : [FILL, fade]} class="h-[calc(var(--u)*30)] w-full flex-row items-center gap-[calc(var(--u)*10)] rounded-(--radius-6) focus-visible:ring-2 focus-visible:ring-now hover:bg-ink/3"
                >
                  <View class="size-4 shrink-0 items-center justify-center">
                    {toggles ? <Image testID="runs-chevron" src={iconSource(open ? "down" : "right", token("weak"))} class="size-[calc(var(--u)*14)]" /> : null}
                  </View>
                  <StateMark icon={line.icon} />
                  {line.id === undefined ? null : <TaskId id={line.id} inRow slot={`run:${line.id}`} />}
                  {line.result === undefined ? null : (
                    <Text testID={`run-result:${line.key}`} class={`text-(length:--fs-ui-13) ${line.failed ? "text-err" : line.current ? "text-ink" : "text-mid"} ${line.current ? "font-medium" : ""}`}>{line.result}</Text>
                  )}
                  <View class="flex-1" />
                  {props.agent === undefined ? null : <Text class="min-w-0 shrink text-(length:--fs-ui-13) text-weak line-clamp-1">{props.agent}</Text>}
                  <Text class="w-[calc(var(--u)*64)] shrink-0 text-right text-(length:--fs-ui-13) tabular-nums text-weak">{line.took ?? ""}</Text>
                  <Text class="w-[calc(var(--u)*40)] shrink-0 text-right text-(length:--fs-ui-13) tabular-nums text-weak">{formatMessageTime(line.at)}</Text>
                </BaseButton>
              );
            })}
            {open && lines.length > RUNS_SHOWN ? (
              <View testID="runs-all" style={fade} class="h-[calc(var(--u)*30)] justify-center pl-[calc(var(--u)*26)]">
                <Text class="text-(length:--fs-ui-13) font-medium text-mid">{WORDS.allRuns(lines.length)}</Text>
              </View>
            ) : null}
          </>
        );
      }}
    </View>
  );
}

/** The line of the shown link: its id to copy, its commands, and its time or what it waits for. */
export function LinkLine(props: { readonly id: string; readonly command?: string | undefined; readonly note?: string | (() => string | undefined) | undefined }) {
  return (
    <View testID="link-line" class="min-h-(--size-control-sm) flex-row items-center gap-[calc(var(--u)*8)]">
      <TaskId id={props.id} testID="link-id" slot={`link:${props.id}`} />
      <Text style={codeStyle()} testID="link-command" class="min-w-0 flex-1 font-mono text-(length:--fs-code-12) text-weak line-clamp-1">
        {props.command ?? ""}
      </Text>
      {props.note === undefined ? null : (
        <Text testID="link-note" class="shrink-0 text-(length:--fs-ui-13) leading-[18px] tabular-nums text-weak">
          {() => {
            const note = typeof props.note === "function" ? props.note() : props.note;
            return note ?? "";
          }}
        </Text>
      )}
    </View>
  );
}

/** A link that has nothing else to show: its state, its commit and when that was. */
export function LinkRecordRow(props: { readonly detail: Pick<TaskDetail, "chain" | "links">; readonly link: TaskLink; readonly now?: () => number }) {
  const readNow = props.now ?? (() => Date.now());
  const record = linkRecord(props.detail, props.link, untracked(() => readNow()));
  return (
    <View testID="link-record" class="min-h-[calc(var(--u)*30)] flex-row items-center gap-[calc(var(--u)*12)]">
      <StateMark icon={record.icon} />
      <Text testID="record-state" class="text-(length:--fs-ui-13) leading-[18px] font-medium text-ink">{record.state}</Text>
      <Text style={codeStyle()} testID="record-commit" class="min-w-0 flex-1 font-mono text-(length:--fs-code-12) text-weak line-clamp-1">{record.commit ?? ""}</Text>
      <Text testID="record-when" class="shrink-0 text-(length:--fs-ui-13) leading-[18px] tabular-nums text-weak">
        {() => linkRecord(props.detail, props.link, readNow()).when}
      </Text>
    </View>
  );
}

/** The end of what a link's commands wrote: read while they run, and once more when they ended; `record` when ended commands wrote nothing. */
export function LinkOutput(props: {
  readonly client: OperadClient;
  readonly task: string;
  readonly link: () => TaskLink | undefined;
  readonly record: (link: TaskLink) => JSX.Element;
  /** For the button that jumps to the end of the output (./pages.tsx's LogTail). */
  readonly tail?: { readonly jump: Jumping; readonly bind: (toEnd: () => void) => void };
}) {
  const output = signal<string | undefined>(undefined);
  const failure = signal<string | undefined>(undefined);
  const stop = new AbortController();
  let reading = false;
  let again = false;
  let state: string | undefined;
  const read = (number: number): void => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    void props.client
      .readLinkOutput(props.task, String(number), stop.signal)
      .then(
        (link) => {
          if (stop.signal.aborted) return;
          failure.set(undefined);
          output.set(link.output ?? "");
        },
        (error: unknown) => {
          // What was read stays; the next read may go well.
          if (!stop.signal.aborted && output() === undefined) failure.set(messageOf(error));
        },
      )
      .then(() => {
        reading = false;
        if (!again || stop.signal.aborted) return;
        again = false;
        read(number);
      });
  };
  effect(() => {
    const link = props.link();
    if (link === undefined) return;
    state = link.state;
    read(link.number);
  });
  const timer = setInterval(() => {
    const link = props.link();
    if (link !== undefined && state === "open" && !reading) read(link.number);
  }, OUTPUT_READ_MS);
  cleanup(() => {
    clearInterval(timer);
    stop.abort();
  });
  // What is drawn, as a value that changes only when the kind does: output that grows leaves the box, and the place in it, alone.
  const draws = computed((): string => {
    if (failure() !== undefined) return "failed";
    const link = props.link();
    return output() === "" && link !== undefined && link.state !== "open" ? "record" : `log:${link?.number}`;
  });
  return (
    <View>
      {() => {
        const kind = draws();
        if (kind === "failed") {
          return (
            <LoadFailed
              testID="link-output-error"
              text={untracked(failure) ?? ""}
              onRetry={() => {
                const link = props.link();
                if (link !== undefined) read(link.number);
              }}
            />
          );
        }
        // Another link's output is another box, which opens at its end.
        const link = kind === "record" ? props.link() : undefined;
        if (link !== undefined) return props.record(link);
        return (
          <View testID="link-output" class="rounded-(--radius-16) border border-edge px-[calc(var(--u)*16)] py-[calc(var(--u)*12)]">
            <LogTail testID="link-log" text={() => output() ?? ""} class="max-h-[420px]" small {...(props.tail === undefined ? {} : { tail: props.tail })} />
          </View>
        );
      }}
    </View>
  );
}

/** An image of the chain's branch under its name, at its own shape and at most its own size; the name alone while it cannot be read. */
function TaskPicture(props: { readonly client: OperadClient; readonly task: string; readonly commit: string; readonly path: string }) {
  const source = signal<string | undefined>(undefined);
  const size = signal<{ readonly width: number; readonly height: number } | undefined>(undefined);
  const stop = new AbortController();
  cleanup(() => stop.abort());
  void props.client.readTaskFile(props.task, { commit: props.commit, path: props.path }, stop.signal).then(
    (file) => {
      if (!stop.signal.aborted) source.set(imageSource(file));
    },
    () => undefined,
  );
  return (
    <View>
      {() => {
        const src = source();
        if (src === undefined) return null;
        return (
          <Image
            testID={`picture:${props.path}`}
            role="image"
            accessibilityLabel={props.path}
            src={src}
            onLoad={({ size: read }) => size.set(read)}
            onError={() => source.set(undefined)}
            class="w-full rounded-(--radius-12) border border-edge"
            style={{
              objectFit: "contain",
              aspectRatio: (size()?.width ?? 16) / (size()?.height ?? 10),
              ...(size() === undefined ? {} : { maxWidth: size()?.width ?? 0 }),
            }}
          />
        );
      }}
    </View>
  );
}

/** Files by name, each image under its own; one in `notCommitted` by its name only, since the commit holds another content of it or none. */
function Files(props: {
  readonly client: OperadClient;
  readonly task: string;
  readonly commit: string | undefined;
  readonly files: readonly string[];
  readonly notCommitted?: readonly string[];
}) {
  const { commit, notCommitted = [] } = props;
  return (
    <View testID="link-files" class="gap-[calc(var(--u)*10)]">
      {props.files.map((path) => (
        <View class="gap-[calc(var(--u)*8)]">
          <View class="flex-row items-center gap-[calc(var(--u)*8)]">
            <Icon name="file" color={token("weak")} size={14} />
            <Text style={codeStyle()} testID={`file:${path}`} class="min-w-0 flex-1 font-mono text-(length:--fs-code-12) leading-[18px] text-mid">{path}</Text>
          </View>
          {commit === undefined || imageType(path) === undefined || notCommitted.includes(path) ? null : (
            <TaskPicture client={props.client} task={props.task} commit={commit} path={path} />
          )}
        </View>
      ))}
    </View>
  );
}

/** What a person link asks approval of: the result before it, and the files that changed, the images in place. */
export function Approval(props: { readonly client: OperadClient; readonly task: string; readonly asks: ApprovalAsked; readonly env?: ChipEnv }) {
  const { asks } = props;
  return (
    <View testID="approval" class="gap-[calc(var(--u)*20)]">
      {asks.result === undefined || asks.result === "" ? null : <Markdown text={asks.result} {...(props.env === undefined ? {} : { env: props.env })} />}
      {asks.commit === undefined ? null : (
        <Text style={codeStyle()} testID="approval-commit" class="font-mono text-(length:--fs-code-12) leading-[18px] text-weak line-clamp-1">
          {asks.commit}
        </Text>
      )}
      {asks.files.length === 0 ? null : <Files client={props.client} task={props.task} commit={asks.commit} files={asks.files} {...(asks.notCommitted === undefined ? {} : { notCommitted: asks.notCommitted })} />}
    </View>
  );
}

/** The images an ended agent link made, in place; nothing when it made none. */
export function LinkImages(props: { readonly client: OperadClient; readonly task: string; readonly number: number }) {
  const made = signal<{ readonly commit?: string; readonly files: readonly string[] } | undefined>(undefined);
  const stop = new AbortController();
  cleanup(() => stop.abort());
  void props.client.readLinkFiles(props.task, String(props.number), stop.signal).then(
    (read) => {
      if (!stop.signal.aborted) made.set(read);
    },
    () => undefined,
  );
  return (
    <View>
      {() => {
        const read = made();
        const images = (read?.files ?? []).filter((path) => imageType(path) !== undefined);
        return images.length === 0 ? null : (
          <View class="pt-[calc(var(--u)*8)]">
            <Files client={props.client} task={props.task} commit={read?.commit} files={images} />
          </View>
        );
      }}
    </View>
  );
}
