// The steps of a task on the phone (boards TaskChain, TaskChainCheck, TaskChainReview, TaskChainMany): the row of
// text tabs under the bar, and what a step shows when it is not the chat: its line, the end of its commands' log, a
// review's findings and reviewer, an approval, and the earlier runs as rows. What is chosen and shown is decided in
// desktop/src/logic/phonesteps.ts and chain.ts; this file only draws it.
import { jumping } from "../../desktop/app/jumping";
import { AT_END, newestOfText } from "../../desktop/src/logic/jump";
import { JumpButton } from "./jump";
import { cleanup, computed, effect, fontScale, Image, Scroll, signal, Text, token, untracked, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { JSX, ScrollRef, ViewRef } from "nsh/types";
import type { ApprovalAsked, OperadClient, TaskDetail, TaskLink } from "../../desktop/src/api/operad-api";
import { StateMark } from "../../desktop/app/ui";
import { shadow } from "../../desktop/app/raised";
import type { ChipEnv } from "../../desktop/app/taskchip";
import { codeStyle } from "../../desktop/app/typeface";
import { asksSomething, imageSource, imageType, kindName, linkCommand, linkRecord, reviewOfLink, stripFade, type LinkView } from "../../desktop/src/logic/chain";
import { agentMark, orderFindings } from "../../desktop/src/logic/chatpage";
import { messageOf } from "../../desktop/src/logic/host";
import { iconSource } from "../../desktop/src/logic/icons";
import { logEnd, nameLimit, otherRuns, stepLine, type StepTab } from "../../desktop/src/logic/phonesteps";
import { modelTextFrom } from "../../desktop/src/logic/modelnames";
import { WORDS } from "../../desktop/src/logic/words";
import { Findings, Markdown } from "./transcript";

/** How often the output of running commands is read again. */
const OUTPUT_READ_MS = 1_000;

/**
 * The steps as text tabs, as a project's Chat and Tasks are: 44 tall, 15 wide a side, 24 between. The row scrolls sideways when
 * the tabs do not fit, brings the shown one into view and fades 28 (the shared `stripFade`, from the measured widths) only when
 * they are wider than the strip; the native fade then shows at the edge that hides some. A step not begun is `weak` and cannot be pressed.
 */
export function StepTabs(props: {
  readonly tabs: () => readonly StepTab[];
  readonly shown: () => string | undefined;
  readonly onChoose: (tab: StepTab) => void;
  /** A name drawn at its width limit is cut: its whole name heads the step's content. */
  readonly onWidth: (kind: string, width: number) => void;
}) {
  // The measured widths of the strip and of the tabs in it: the fade is there only where the tabs are wider than the strip.
  const strip = signal(0);
  const tabsWidth = signal(0);
  const fade = computed(() => stripFade(tabsWidth(), strip()));
  return (
    <View role="tablist" testID="step-tabs" class="mt-[2px] shrink-0 border-b border-edge">
      <Scroll horizontal fadingEdgeLength={fade()} testID="step-tabs-scroll" scrollbar={false} onLayout={({ bounds }) => strip.set(bounds.size.width)}>
        <View class="flex-row px-2" testID="step-tabs-row" onLayout={({ bounds }) => tabsWidth.set(bounds.size.width)}>
        {() => {
          const shown = props.shown();
          return props.tabs().map((tab) => {
            const on = tab.id === shown;
            const label = [kindName(tab.id), ...(tab.count === undefined ? [] : [String(tab.count)]), ...(tab.mark === "failed" ? [WORDS.failed] : [])].join(" ");
            return (
              // The wrapper is what is brought into view: its 12 a side are the tab's gap, so a tab stands clear of the edge's fade.
              <View
                class="px-3"
                ref={(el: ViewRef) => {
                  if (on) el.reveal({ horizontal: "nearest", animated: false });
                }}
              >
                <BaseButton
                  testID={tab.later ? `step-later:${tab.id}` : `step:${tab.id}`}
                  role="tab"
                  accessibilityLabel={label}
                  accessibilityState={{ selected: on, disabled: tab.later }}
                  disabled={tab.later}
                  onPress={() => props.onChoose(tab)}
                  class="h-11 min-w-11 flex-row items-center gap-[6px] focus-visible:ring-2 focus-visible:ring-now"
                >
                  {/* The name's own box holds the limit, so the button, the count, the mark and the underline end where the text does. */}
                  <View testID={`step-namebox:${tab.id}`} class="shrink" style={{ maxWidth: nameLimit(fontScale()) }}>
                    <Text
                      testID={`step-name:${tab.id}`}
                      onLayout={({ bounds }) => props.onWidth(tab.id, bounds.size.width)}
                      class={`text-[15px] line-clamp-1 ${on ? "font-semibold text-ink" : tab.later ? "text-weak" : "text-mid"}`}
                    >
                      {kindName(tab.id)}
                    </Text>
                  </View>
                  {tab.count === undefined ? null : (
                    <Text testID={`step-count:${tab.id}`} class="text-[15px] tabular-nums text-weak">
                      {String(tab.count)}
                    </Text>
                  )}
                  {tab.mark === "now" ? <View testID={`step-mark:${tab.id}:now`} class="size-[6px] rounded-full bg-step" /> : null}
                  {tab.mark === "failed" ? (
                    <Image testID={`step-mark:${tab.id}:failed`} accessibilityLabel={WORDS.failed} src={iconSource("x", token("err"))} class="size-[10px]" />
                  ) : null}
                  {on ? <View testID={`step-line:${tab.id}`} class="absolute inset-x-0 bottom-0 h-[2px] bg-ink" /> : null}
                </BaseButton>
              </View>
            );
          });
        }}
        </View>
      </Scroll>
    </View>
  );
}

/** The end of what a run's commands wrote: read while it runs and once more when it ended; what was read stays when a read fails. */
function LinkLog(props: {
  readonly client: OperadClient;
  readonly task: string;
  readonly number: number;
  readonly open: () => boolean;
  /** Told the lines the box is about to show; `show` puts them there. */
  readonly onShow: (lines: string, show: () => void) => void;
}) {
  const output = signal<string | undefined>(undefined);
  const stop = new AbortController();
  let reading = false;
  let again = false;
  const read = (): void => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    void props.client
      .readLinkOutput(props.task, String(props.number), stop.signal)
      .then(
        (link) => {
          if (stop.signal.aborted) return;
          const text = link.output ?? "";
          props.onShow(logEnd(text), () => output.set(text));
        },
        (error: unknown) => {
          if (!stop.signal.aborted && output() === undefined) output.set(messageOf(error));
        },
      )
      .then(() => {
        reading = false;
        if (!again || stop.signal.aborted) return;
        again = false;
        read();
      });
  };
  // Read at once, and again when the run's state changes (it ended: its last lines).
  effect(() => {
    props.open();
    untracked(read);
  });
  const timer = setInterval(() => {
    if (props.open() && !reading) read();
  }, OUTPUT_READ_MS);
  cleanup(() => {
    clearInterval(timer);
    stop.abort();
  });
  return (
    <View>
      {() => {
        const text = output();
        if (text === undefined || text === "") return null;
        return (
          <View testID="link-output" class="rounded-(--radius-16) border border-edge py-3">
            <Scroll horizontal testID="link-log-scroll" contentClass="px-[14px]">
              <Text style={codeStyle()} testID="link-log" class="font-mono text-xs leading-5 text-mid">
                {logEnd(text)}
              </Text>
            </Scroll>
          </View>
        );
      }}
    </View>
  );
}

/** A file's name, and the picture of it when it is an image of the chain's branch. */
function Picture(props: { readonly client: OperadClient; readonly task: string; readonly commit: string; readonly path: string }) {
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
            style={{ objectFit: "contain", aspectRatio: (size()?.width ?? 16) / (size()?.height ?? 10) }}
          />
        );
      }}
    </View>
  );
}

function Files(props: { readonly client: OperadClient; readonly task: string; readonly commit: string | undefined; readonly files: readonly string[]; readonly notCommitted?: readonly string[] }) {
  const { commit, notCommitted = [] } = props;
  return (
    <View testID="link-files" class="gap-[10px]">
      {props.files.map((path) => (
        <View class="gap-2">
          <Text style={codeStyle()} testID={`file:${path}`} class="font-mono text-xs leading-[18px] text-mid">
            {path}
          </Text>
          {commit === undefined || imageType(path) === undefined || notCommitted.includes(path) ? null : <Picture client={props.client} task={props.task} commit={commit} path={path} />}
        </View>
      ))}
    </View>
  );
}

/** What a person link asks approval of: the result before it, and the files that changed, the images in place. */
export function Approval(props: { readonly client: OperadClient; readonly task: string; readonly asks: ApprovalAsked; readonly env: ChipEnv }) {
  const { asks } = props;
  return (
    <View testID="approval" class="gap-5">
      {asks.result === undefined || asks.result === "" ? null : <Markdown text={asks.result} env={props.env} />}
      {asks.commit === undefined ? null : (
        <Text style={codeStyle()} testID="approval-commit" class="font-mono text-xs leading-[18px] text-weak line-clamp-1">
          {asks.commit}
        </Text>
      )}
      {asks.files.length === 0 ? null : (
        <Files client={props.client} task={props.task} commit={asks.commit} files={asks.files} {...(asks.notCommitted === undefined ? {} : { notCommitted: asks.notCommitted })} />
      )}
    </View>
  );
}

/** The images an ended agent step made, in place; nothing when it made none. */
export function StepImages(props: { readonly client: OperadClient; readonly task: string; readonly number: number }) {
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
        return images.length === 0 ? null : <Files client={props.client} task={props.task} commit={read?.commit} files={images} />;
      }}
    </View>
  );
}

/** A raised row (46, radius 16) with a mark, a name and a chevron that opens a task's chat: the reviewer's. */
function ChatRow(props: { readonly client: OperadClient; readonly task: string; readonly onOpen: () => void }) {
  const name = signal<string>(WORDS.review);
  const stop = new AbortController();
  cleanup(() => stop.abort());
  void props.client.readTask(props.task, stop.signal).then(
    (read) => {
      const model = modelTextFrom(read);
      if (!stop.signal.aborted && model !== "") name.set(model);
    },
    () => undefined,
  );
  return (
    <BaseButton
      testID="step-chat"
      onPress={props.onOpen}
      style={{ boxShadow: shadow("lift") }}
      class="min-h-[46px] w-full flex-row items-center gap-[10px] rounded-(--radius-16) bg-lift px-[14px] focus-visible:ring-2 focus-visible:ring-now"
    >
      <View class="size-[22px] items-center justify-center rounded-full bg-fill">
        <Text class="text-xs font-semibold text-mid">{() => agentMark(name())}</Text>
      </View>
      <Text testID="step-chat-name" class="min-w-0 flex-1 text-base font-medium text-ink line-clamp-1">
        {() => name()}
      </Text>
      <Image src={iconSource("right", token("weak"))} class="size-[18px]" />
    </BaseButton>
  );
}

/** The earlier runs of the shown step as rows of 46 with a hairline between; a press shows that run in the same place. */
function Runs(props: { readonly detail: () => TaskDetail | undefined; readonly link: () => TaskLink | undefined; readonly now: () => number; readonly onRun: (number: number, at: number) => void }) {
  return (
    <View testID="runs" class="-mt-[6px]">
      {() => {
        const detail = props.detail();
        const link = props.link();
        if (detail === undefined || link === undefined) return null;
        const rows = otherRuns(detail, link, link.state === "open" ? props.now() : 0);
        return rows.map((row, index) => (
          <BaseButton
            testID={`run:${row.key}`}
            accessibilityLabel={[row.result ?? "", row.took ?? ""].filter((part) => part !== "").join(", ") || row.key}
            onPress={() => props.onRun(row.number, row.startedAt)}
            class={`min-h-[46px] w-full flex-row items-center gap-3 focus-visible:ring-2 focus-visible:ring-now ${index === rows.length - 1 ? "" : "border-b border-ink/9"}`}
          >
            <StateMark icon={row.icon} />
            <Text testID={`run-result:${row.key}`} class={`min-w-0 flex-1 text-base leading-[22px] ${row.failed ? "text-err" : "text-mid"}`}>
              {row.result ?? ""}
            </Text>
            <Text class="shrink-0 text-sm tabular-nums text-weak">{[row.took, formatTime(row.startedAt)].filter((part) => part !== undefined).join(" · ")}</Text>
            <Image src={iconSource("right", token("weak"))} class="size-[18px]" />
          </BaseButton>
        ));
      }}
    </View>
  );
}

function formatTime(ms: number): string {
  const date = new Date(ms);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** What a step shows when it is not the chat. */
export function StepPanel(props: {
  readonly client: OperadClient;
  readonly task: string;
  readonly detail: () => TaskDetail | undefined;
  readonly link: () => TaskLink | undefined;
  readonly content: () => LinkView;
  /** What the chips of task ids in a review's findings and an approval's result do. */
  readonly env: ChipEnv;
  /** The shown step's name was cut in its tab: it heads the content whole. */
  readonly cut: () => boolean;
  readonly now: () => number;
  readonly onRun: (number: number, at: number) => void;
  readonly onOpenChat: (chat: string) => void;
}): JSX.Element {
  // The button that jumps to the end of the panel (./jump.tsx). A panel opens at its top, unlike a chat.
  const jump = jumping();
  jump.placed({ offset: 0 });
  let panel: ScrollRef | undefined;
  // What the output box last showed, and of which run. New lines below a reader put up the dot; a reader at the end
  // stays at the end.
  let shown: { readonly number: number; readonly lines: string } | undefined;
  const onLog = (number: number, lines: string, show: () => void): void => {
    const before = shown;
    shown = { number, lines };
    if (before?.number !== number) {
      jump.replaced(newestOfText(lines));
      show();
      return;
    }
    const follow = before.lines !== lines && jump.distance() <= AT_END;
    jump.arrived(newestOfText(lines));
    show();
    if (follow) panel?.scrollToEnd({ animated: false });
  };
  return (
    <View class="relative min-h-0 flex-1">
      <Scroll
        ref={(el) => {
          panel = el;
        }}
        testID="step-panel"
        class="min-h-0 flex-1"
        onScroll={jump.scrolled}
        onLayout={({ bounds }) => jump.placed({ viewport: bounds.size.height })}
      >
        {/* The whole content: how high it is says where its end stands. */}
        <View class="gap-4 px-5 pt-2 pb-4" onLayout={({ bounds }) => jump.placed({ content: bounds.size.height })}>
          {() => {
            const detail = props.detail();
            const link = props.link();
            if (detail === undefined || link === undefined) return null;
            return untracked(() => <StepBody {...props} detail={detail} link={link} onLog={onLog} />);
          }}
        </View>
      </Scroll>
      {/* No message field under a step's page: its own buttons, when a task has them, stand in the foot. */}
      <JumpButton jump={jump} toEnd={() => panel?.scrollToEnd({ animated: false })} field={() => false} />
    </View>
  );
}

function StepBody(props: {
  readonly client: OperadClient;
  readonly task: string;
  readonly detail: TaskDetail;
  readonly link: TaskLink;
  readonly onLog: (number: number, lines: string, show: () => void) => void;
  readonly content: () => LinkView;
  /** What the chips of task ids in a review's findings and an approval's result do. */
  readonly env: ChipEnv;
  readonly cut: () => boolean;
  readonly now: () => number;
  readonly onRun: (number: number, at: number) => void;
  readonly onOpenChat: (chat: string) => void;
}) {
  const { detail, link, client } = props;
  const content = untracked(props.content);
  const open = (): boolean => link.state === "open";
  const command = content === "exec" ? linkCommand(detail, link) : undefined;
  const review = content === "review" ? reviewOfLink(link) : undefined;
  const record = (): ReturnType<typeof linkRecord> => linkRecord(detail, link, props.now());
  return (
    <>
      {() => (props.cut() ? <Text testID="step-title" class="text-base leading-[22px] font-semibold text-ink">{kindName(link.kind)}</Text> : null)}
      <View testID="step-head" class="min-h-6 flex-row items-center gap-[10px]">
        {() => {
          const line = stepLine(detail, link, open() ? props.now() : 0);
          return (
            <>
              <StateMark icon={line.icon} />
              <Text testID="step-result" class={`min-w-0 shrink text-base leading-[22px] font-semibold ${line.failed ? "text-err" : "text-ink"}`}>
                {line.text}
              </Text>
              <View class="flex-1" />
              <Text testID="step-when" class="shrink-0 text-sm tabular-nums text-weak">
                {[line.took, line.at].filter((part) => part !== undefined).join(" · ")}
              </Text>
            </>
          );
        }}
      </View>
      {command === undefined ? null : (
        <Text style={codeStyle()} testID="step-command" class="-mt-2 font-mono text-sm leading-5 text-mid">
          {command}
        </Text>
      )}
      {content === "exec" ? <LinkLog client={client} task={props.task} number={link.number} open={open} onShow={(lines, show) => props.onLog(link.number, lines, show)} /> : null}
      {review === undefined || review.findings === undefined || review.findings.length === 0 ? null : <Findings findings={orderFindings(review.findings)} env={props.env} />}
      {review === undefined || link.reviewTaskId === undefined ? null : (
        <ChatRow client={client} task={link.reviewTaskId} onOpen={() => props.onOpenChat(review.id)} />
      )}
      {content === "person" && asksSomething(link.asks) ? <Approval client={client} task={props.task} asks={link.asks} env={props.env} /> : null}
      {content === "agent" || content === "person" ? (
        <View testID="step-record" class="flex-row items-center gap-3">
          <Text style={codeStyle()} testID="record-commit" class="min-w-0 flex-1 font-mono text-xs text-weak line-clamp-1">
            {record().commit ?? ""}
          </Text>
          <Text testID="record-when" class="shrink-0 text-sm tabular-nums text-weak">
            {() => record().when}
          </Text>
        </View>
      ) : null}
      {content === "agent" && link.taskId !== undefined ? (
        <ChatRow client={client} task={link.taskId} onOpen={() => props.onOpenChat(link.taskId ?? "")} />
      ) : null}
      {content === "agent" && link.state !== "open" ? <StepImages client={client} task={props.task} number={link.number} /> : null}
      {() => {
        const asked = props.detail.asks;
        if (props.detail.state !== "pending" || asked === undefined || !asksSomething(asked)) return null;
        if ((props.detail.links ?? []).some((item) => item.state === "open" && item.asks !== undefined)) return null;
        return <Approval client={client} task={props.task} asks={asked} env={props.env} />;
      }}
      <Runs detail={() => props.detail} link={() => link} now={props.now} onRun={props.onRun} />
    </>
  );
}
