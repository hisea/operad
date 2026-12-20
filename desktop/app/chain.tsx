// A task's chain on the raised look's boards `Chain` and `ChainTask`: the links
// of an opened row of the Tasks page, and in the opened task the list of its
// links and what shows the chosen one when no chat does: the output of its
// commands, what the person is asked to approve, or a review's findings. What
// each link shows is decided in ../src/logic/chain.ts.
import { cleanup, effect, Image, type JSX, linkedSignal, Scroll, signal, Text, token, untracked, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { ViewRef } from "nsh/types";
import type { ApprovalAsked, OperadClient, TaskDetail, TaskLink, TaskSummary } from "../src/api/operad-api";
import { chainRowLinks, imageSource, imageType, linkRecord, type LinkPill } from "../src/logic/chain";
import { messageOf } from "../src/logic/host";
import { iconSource } from "../src/logic/icons";
import { Markdown } from "./chat";
import { LogTail } from "./pages";
import { shadow } from "./raised";
import { codeStyle } from "./typeface";
import { TaskId } from "./taskid";
import type { ChipEnv } from "./taskchip";
import { Icon, LoadFailed, StateMark } from "./ui";

/** How often the output of running commands is read again. */
const OUTPUT_READ_MS = 1_000;

/** The links under an opened row: each 30px, its icon on one line with the others', its kind, and what happened to it. */
export function ChainRowLinks(props: { readonly task: TaskSummary; readonly now?: () => number }) {
  const readNow = props.now ?? (() => Date.now());
  const links = chainRowLinks(props.task, untracked(() => readNow()));
  // The icons stand under the row's title: past the row's own icon (16px) and the gap after it, which the scale grows.
  return (
    <View testID={`links:${props.task.id}`} class="pb-[calc(var(--u)*6)] pl-4">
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
              {link.kind}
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

/** How far a hidden edge of the strip fades, in points. */
const STRIP_FADE = 28;

/**
 * The links of an opened chain as pills in a well, the shown one raised; a kind still to come is a weak word with no number, a failed
 * run has a cross in `err`. The pills are one tab list: one stop of Tab, the arrows move along it, Home and End go to its ends.
 * In the strip under the toolbar (`strip`) they stand in one line that scrolls sideways, with the shown one in view and a fade over
 * an edge that hides pills.
 */
export function LinkPills(props: {
  readonly pills: () => readonly LinkPill[];
  readonly shown: () => number | undefined;
  readonly onChoose: (number: number) => void;
  readonly strip?: boolean;
  /** The well's size, as it is laid out. */
  readonly onSize?: (size: { readonly width: number; readonly height: number }) => void;
}) {
  const strip = props.strip === true;
  // The pill that is the tab stop: the shown one, until an arrow moves it.
  const stop = linkedSignal((): number | undefined => props.shown());
  let wantFocus = false;
  const move = (key: string): void => {
    const numbers = untracked(props.pills).flatMap((pill) => (pill.number === undefined ? [] : [pill.number]));
    if (numbers.length === 0) return;
    const at = numbers.indexOf(untracked(stop) ?? -1);
    const next = key === "ArrowLeft" ? numbers[Math.max(0, at - 1)] : key === "ArrowRight" ? numbers[Math.min(numbers.length - 1, at + 1)] : key === "Home" ? numbers[0] : numbers.at(-1);
    if (next === undefined || next === untracked(stop)) return;
    wantFocus = true;
    stop.set(next);
  };
  const well = (
    <View
      testID={strip ? "links:strip" : "links"}
      role="tablist"
      onLayout={({ bounds }) => props.onSize?.({ width: bounds.size.width, height: bounds.size.height })}
      onKeyDown={({ key }) => {
        if (key === "ArrowLeft" || key === "ArrowRight" || key === "Home" || key === "End") move(key);
      }}
      class={`flex-row items-center self-start rounded-[calc(var(--u)*18)] bg-well p-[calc(var(--u)*2)] ${strip ? "shrink-0" : "flex-wrap"}`}
    >
      {() => {
        const shown = props.shown();
        const tabStop = stop() ?? shown;
        return props.pills().map((pill) => {
          const { number } = pill;
          if (number === undefined) {
            return (
              <View testID={`link-later:${pill.kind}`} class="m-[calc(var(--u)*1)] h-[calc(var(--u)*28)] shrink-0 justify-center px-[calc(var(--u)*12)]">
                <Text class="text-(length:--fs-ui-13) font-medium text-weak">{pill.kind}</Text>
              </View>
            );
          }
          const on = shown === number;
          return (
            <BaseButton
              role="tab"
              testID={`link:${number}`}
              accessibilityLabel={`${number} ${pill.kind}`}
              selected={on}
              focusable={tabStop === number}
              ref={(el: ViewRef) => {
                if (strip && on) el.reveal({ horizontal: "nearest", animated: false });
                if (wantFocus && tabStop === number) {
                  wantFocus = false;
                  el.focus();
                  if (strip) el.reveal({ horizontal: "nearest", animated: false });
                }
              }}
              onPress={() => props.onChoose(number)}
              style={on ? { boxShadow: shadow("lift") } : undefined}
              class={`m-[calc(var(--u)*1)] h-[calc(var(--u)*28)] shrink-0 flex-row items-center gap-[calc(var(--u)*6)] rounded-(--radius-16) px-[calc(var(--u)*12)] focus-visible:ring-2 focus-visible:ring-now ${on ? "bg-lift" : "hover:bg-ink/3"}`}
            >
              <Text class="text-(length:--fs-ui-13) font-medium tabular-nums text-weak">{String(number)}</Text>
              <Text class={`text-(length:--fs-ui-13) font-medium ${on ? "text-ink" : "text-mid"}`}>{pill.kind}</Text>
              {pill.dot === "now" ? <View testID={`link-dot:${number}:now`} class={`size-1.5 rounded-full ${DOT.now}`} /> : null}
              {pill.dot === "failed" ? <Image testID={`link-dot:${number}:failed`} src={iconSource("x", token("err"))} class="size-[calc(var(--u)*10)]" /> : null}
            </BaseButton>
          );
        });
      }}
    </View>
  );
  return strip ? (
    <Scroll testID="link-strip-scroll" horizontal fadingEdgeLength={{ start: STRIP_FADE, end: STRIP_FADE }} class="min-w-0 shrink">
      {well}
    </Scroll>
  ) : (
    well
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
  return (
    <View>
      {() => {
        const line = failure();
        if (line !== undefined) {
          return (
            <LoadFailed
              testID="link-output-error"
              text={line}
              onRetry={() => {
                const link = props.link();
                if (link !== undefined) read(link.number);
              }}
            />
          );
        }
        const link = props.link();
        if (output() === "" && link !== undefined && link.state !== "open") return props.record(link);
        return (
          <View testID="link-output" class="rounded-(--radius-16) border border-edge px-[calc(var(--u)*16)] py-[calc(var(--u)*12)]">
            <LogTail testID="link-log" text={() => output() ?? ""} class="max-h-[420px]" small />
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
