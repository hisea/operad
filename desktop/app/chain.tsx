// A task's chain on the raised look's boards `Chain` and `ChainTask`: the links
// of an opened row of the Tasks page, and in the opened task the list of its
// links and what shows the chosen one when no chat does: the output of its
// commands, what the person is asked to approve, or a review's findings. What
// each link shows is decided in ../src/logic/chain.ts.
import { cleanup, Clipboard, effect, Image, type JSX, signal, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { ApprovalAsked, OperadClient, TaskDetail, TaskLink, TaskSummary } from "../src/api/operad-api";
import { chainRowLinks, imageSource, imageType, linkRecord, type LinkPill } from "../src/logic/chain";
import { messageOf } from "../src/logic/host";
import { WORDS } from "../src/logic/words";
import { Markdown } from "./chat";
import { LogTail } from "./pages";
import { shadow } from "./raised";
import { Icon, IconButton, LoadFailed, StateMark } from "./ui";

/** How often the output of running commands is read again. */
const OUTPUT_READ_MS = 1_000;

/** The links under an opened row: each 30px, its icon on one line with the others', its kind, and what happened to it. */
export function ChainRowLinks(props: { readonly task: TaskSummary }) {
  const links = chainRowLinks(props.task, Date.now());
  return (
    <View testID={`links:${props.task.id}`} class="pb-1.5 pl-7">
      {links.map((link, index) => (
        <View testID={`link-row:${props.task.id}:${index + 1}`} class="min-h-[30px] flex-row items-center gap-3">
          <View class="relative self-stretch w-4 shrink-0 items-center justify-center">
            {index === 0 ? null : <View class="absolute top-0 left-[7.5px] h-[5px] w-px bg-edge" />}
            <StateMark icon={link.icon} />
            {index === links.length - 1 ? null : <View class="absolute bottom-0 left-[7.5px] h-[5px] w-px bg-edge" />}
          </View>
          <Text class={`min-w-14 shrink-0 text-[13px] leading-[18px] font-medium ${link.later ? "text-faint" : "text-ink"}`}>{link.kind}</Text>
          <Text
            testID={`link-text:${props.task.id}:${index + 1}`}
            class={`min-w-0 flex-1 text-[13px] leading-[18px] tabular-nums line-clamp-1 ${link.failed ? "text-err" : "text-weak"}`}
          >
            {link.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

const DOT: Readonly<Record<NonNullable<LinkPill["dot"]>, string>> = { now: "bg-step", failed: "bg-err" };

/** The links of an opened chain as pills in a well, the shown one raised; a kind still to come is a faint word with no number. */
export function LinkPills(props: {
  readonly pills: () => readonly LinkPill[];
  readonly shown: () => number | undefined;
  readonly onChoose: (number: number) => void;
}) {
  return (
    <View testID="links" role="tablist" class="flex-row flex-wrap items-center gap-0.5 self-start rounded-[18px] bg-well p-[3px]">
      {() =>
        props.pills().map((pill) => {
          const { number } = pill;
          if (number === undefined) {
            return (
              <View testID={`link-later:${pill.kind}`} class="h-7 justify-center px-3">
                <Text class="text-[13px] font-medium text-faint">{pill.kind}</Text>
              </View>
            );
          }
          const on = props.shown() === number;
          return (
            <BaseButton
              role="tab"
              testID={`link:${number}`}
              accessibilityLabel={`${number} ${pill.kind}`}
              selected={on}
              onPress={() => props.onChoose(number)}
              style={on ? { boxShadow: shadow("lift") } : undefined}
              class={`h-7 flex-row items-center gap-1.5 rounded-(--radius-16) px-3 focus-visible:ring-2 focus-visible:ring-now ${on ? "bg-lift" : "hover:bg-ink/3"}`}
            >
              <Text class="text-[13px] font-medium tabular-nums text-weak">{String(number)}</Text>
              <Text class={`text-[13px] font-medium ${on ? "text-ink" : "text-mid"}`}>{pill.kind}</Text>
              {pill.dot === undefined ? null : <View testID={`link-dot:${number}:${pill.dot}`} class={`size-1.5 rounded-full ${DOT[pill.dot]}`} />}
            </BaseButton>
          );
        })
      }
    </View>
  );
}

/** The line of the shown link: its id to copy, its commands, and its time or what it waits for. */
export function LinkLine(props: { readonly id: string; readonly command?: string | undefined; readonly note?: string | undefined }) {
  return (
    <View testID="link-line" class="min-h-(--size-control-sm) flex-row items-center gap-2">
      <View class="h-5 shrink-0 justify-center rounded-[5px] bg-ink/6 px-1.5">
        <Text testID="link-id" class="font-mono text-xs text-mid">{props.id}</Text>
      </View>
      <IconButton icon="copy" label={WORDS.copy} testID="copy-link-id" sm onPress={() => void Clipboard.writeText(props.id)} />
      <Text testID="link-command" class="min-w-0 flex-1 font-mono text-xs text-weak line-clamp-1">
        {props.command ?? ""}
      </Text>
      {props.note === undefined ? null : (
        <Text testID="link-note" class="shrink-0 text-[13px] leading-[18px] tabular-nums text-weak">
          {props.note}
        </Text>
      )}
    </View>
  );
}

/** A link that has nothing else to show: its state, its commit and when that was. */
export function LinkRecordRow(props: { readonly detail: Pick<TaskDetail, "chain" | "links">; readonly link: TaskLink }) {
  const record = linkRecord(props.detail, props.link, Date.now());
  return (
    <View testID="link-record" class="min-h-[30px] flex-row items-center gap-3">
      <StateMark icon={record.icon} />
      <Text testID="record-state" class="text-[13px] leading-[18px] font-medium text-ink">{record.state}</Text>
      <Text testID="record-commit" class="min-w-0 flex-1 font-mono text-xs text-weak line-clamp-1">{record.commit ?? ""}</Text>
      <Text testID="record-when" class="shrink-0 text-[13px] leading-[18px] tabular-nums text-weak">{record.when}</Text>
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
          <View testID="link-output" class="rounded-(--radius-16) border border-edge px-4 py-3">
            <LogTail testID="link-log" text={() => output() ?? ""} class="max-h-[420px]" textClass="text-xs" />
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
    <View testID="link-files" class="gap-2.5">
      {props.files.map((path) => (
        <View class="gap-2">
          <View class="flex-row items-center gap-2">
            <Icon name="file" color={token("weak")} size={14} />
            <Text testID={`file:${path}`} class="min-w-0 flex-1 font-mono text-xs leading-[18px] text-mid">{path}</Text>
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
export function Approval(props: { readonly client: OperadClient; readonly task: string; readonly asks: ApprovalAsked }) {
  const { asks } = props;
  return (
    <View testID="approval" class="gap-5">
      {asks.result === undefined || asks.result === "" ? null : <Markdown text={asks.result} />}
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
          <View class="pt-2">
            <Files client={props.client} task={props.task} commit={read?.commit} files={images} />
          </View>
        );
      }}
    </View>
  );
}
