// The one chat page of bots, projects and tasks (ADR 0002 D10) in the settled
// design (desktop/design, commit f7fe18f): the chat as read, then live from
// its stream (src/logic/chatstate.ts). Every message renders Markdown with
// TextView (headings, lists, code, mermaid diagrams, and review findings as a
// structured list — never raw JSON). The brief (embedded after the opener's
// text in the first task message, plus any server-appended `message.added`)
// folds into one line above the message. Messages to the agent sit on `fill` (person at
// the right with no name; session/server full width under their name, folded
// after six lines); agent messages have no box with name and time once per run.
// While a question is open, it docks at the chat's foot in place of the message field.
import { cleanup, Clipboard, effect, Image, keymap, List, signal, Text, token, View } from "nsh";
import { Button as BaseButton, Input, TextView } from "nsh/base";
import type { TextViewCodeBlock } from "nsh/base";
import type { InputRef, ListRef } from "nsh/types";
import { Mermaid } from "nsh-mermaid";
import type { Context, Message, OperadClient, Owner, TaskDetail, TaskSummary } from "../src/api/operad-api";
import {
  agentMark,
  chatFootKind,
  chatRows,
  chatTitle,
  draftToSend,
  foldLongText,
  formatMessageTime,
  isDiagram,
  isFindings,
  parseFindings,
  replyStats,
  instructionMessages,
  senderLabel,
  speakerKindOf,
  splitMessageBrief,
  svgSource,
  withSent,
  type ChatRow,
} from "../src/logic/chatpage";
import type { Review } from "../src/api/operad-api";
import { applyEvent, chatView, followChat, rememberAnswer, type ChatView, type FollowState } from "../src/logic/chatstate";
import { messageOf } from "../src/logic/host";
import { barPulses, checkDuration, shortModel, visibleCheck } from "../src/logic/steps";
import { workingLine } from "../src/logic/working";
import { contextRing, contextRingSource, ringTokens } from "../src/logic/context";
import { taskIsAsking, waitingForTask } from "../src/logic/tasks";
import { messagePieces, runWords, type CallLine, type LiveStep, type Piece, type Run, type RunLine } from "../src/logic/transcript";
import { STATE_WORDS, WORDS } from "../src/logic/words";
import {
  BackButton,
  Muted,
  QuestionCard,
  Refusal,
  useQuestionDrafts,
  StateLine,
  TaskBreadcrumb,
  TaskMetadata,
  Title,
  hasTaskMetadata,
  useTaskControls,
  type ChatOrigin,
  type RiskKind,
  type Route,
} from "./pages";
import { FindingsList } from "./findings";
import { pulseOpacity } from "./pulse";
import { shadow } from "./raised";
import { Icon, IconButton, LoadFailed, Notice, Steps, Toolbar, Weak } from "./ui";

export interface ChatPageProps {
  readonly client: OperadClient;
  readonly chat: string;
  readonly go: (route: Route) => void;
  readonly ownerName?: (owner: Owner) => string;
  readonly origin?: ChatOrigin;
  readonly backLabel?: string;
  readonly onBack?: () => void;
  readonly initialRisk?: RiskKind;
  readonly onConnectionChange?: (state: FollowState) => void;
  readonly onRefusal?: (message: string) => void;
  /** No toolbar and no large title of its own: a page that draws its header (the Project board) mounts the chat under it. */
  readonly bare?: boolean;
}

/** A code block as TextView draws it, highlighted by its language. */
function Code(props: { readonly block: TextViewCodeBlock }) {
  return (
    <View testID="code-block" class="rounded-(--radius-12) bg-fill px-4 py-3.5">
      <TextView
        document={{ blocks: [{ type: "codeBlock", ...props.block }] }}
        classes={{
          codeBlock: "font-mono text-[13px] leading-[21px] text-ink",
        }}
      />
    </View>
  );
}

/** A mermaid block drawn as a picture; its code while it is drawn, or when it cannot be. */
function Diagram(props: { readonly block: TextViewCodeBlock }) {
  const picture = signal<string | undefined>(undefined);
  void Mermaid.render(props.block.code).then(
    (svg) => picture.set(svgSource(svg)),
    () => picture.set(undefined),
  );
  return (
    <View>
      {() => {
        const src = picture();
        return src === undefined ? <Code block={props.block} /> : <Image testID="diagram" src={src} class="w-full" style={{ aspectRatio: 1.6 }} />;
      }}
    </View>
  );
}

/** Markdown as the chat shows it: headings, lists, code, mermaid diagrams and review findings. */
function Markdown(props: { readonly text: string; readonly streaming?: boolean; readonly quiet?: boolean }) {
  const rootClass =
    props.quiet === true
      ? "text-[13px] leading-[19px] text-mid"
      : "font-(family-name:--font-read) text-(length:--size-reading) leading-(length:--size-reading-line) text-ink";
  return (
    <TextView
      markdown={props.text}
      options={{ streaming: props.streaming === true }}
      links="report"
      selectable
      contextMenu={[{ id: "copy" }]}
      classes={{
        root: rootClass,
        paragraph: rootClass,
        heading: "font-(family-name:--font-read) font-semibold text-ink",
        code: "font-mono text-[13px]",
      }}
      renderCodeBlock={(block) => {
        if (props.streaming !== true && isFindings(block)) {
          const parsed = parseFindings(block.code);
          if (parsed !== undefined) return <FindingsList findings={parsed} />;
        }
        return props.streaming !== true && isDiagram(block) ? <Diagram block={block} /> : <Code block={block} />;
      }}
    />
  );
}

/** The folded Brief line (brief embedded in the first task message and/or `message.added`), opened on click to show Markdown in `mid` 13px. */
function BriefFold(props: {
  readonly id: string;
  readonly added: string;
  readonly file?: string;
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
}) {
  const key = `brief:${props.id}`;
  return (
    <View class="gap-2">
      <BaseButton
        testID={key}
        expanded={props.open(key)}
        onPress={() => props.toggle(key)}
        class="-mx-2.5 h-(--size-control) flex-row items-center gap-2 rounded-(--radius-8) px-2.5 hover:bg-fill focus-visible:ring-2 focus-visible:ring-now"
      >
        <Icon name={props.open(key) ? "down" : "right"} color={token("weak")} size={14} />
        <Text class="text-[13px] font-medium text-mid">{WORDS.brief}</Text>
        {props.file === undefined || props.file === "" ? null : <Text class="font-mono text-xs text-weak">{props.file}</Text>}
      </BaseButton>
      {() =>
        props.open(key) ? (
          <View testID={`brief-body:${props.id}`} class="pl-5">
            <Markdown text={props.added} quiet />
          </View>
        ) : null
      }
    </View>
  );
}

/** An agent's header line: a round mark with its first letter, its name, and optional time. */
function AgentWho(props: { readonly id?: string; readonly name: string; readonly time?: number }) {
  const letter = agentMark(props.name);
  return (
    <View {...(props.id === undefined ? {} : { testID: `who:${props.id}` })} class="-mb-[3px] flex-row items-center gap-2">
      <View
        {...(props.id === undefined ? {} : { testID: `mark:${props.id}` })}
        class="size-[22px] shrink-0 items-center justify-center rounded-full bg-fill"
      >
        <Text class="text-xs leading-none font-semibold text-mid">{letter}</Text>
      </View>
      <Text class="text-[13px] leading-[18px] font-semibold text-ink">{props.name}</Text>
      {props.time === undefined ? null : (
        <Text class="text-[13px] leading-[18px] tabular-nums text-weak">{formatMessageTime(props.time)}</Text>
      )}
    </View>
  );
}

/** One call of a tool in an opened run: its tool, summary, and for a failure its word and error line. */
function CallRow(props: { readonly call: CallLine; readonly testID: string }) {
  const { call } = props;
  return (
    <View class="flex-col">
      <View testID={props.testID} class="flex-row items-baseline gap-2.5 py-[3px]">
        <Text class="w-[92px] shrink-0 text-xs leading-[18px] text-weak line-clamp-1">{call.name}</Text>
        <Text class={`min-w-0 flex-1 font-mono text-xs leading-[18px] line-clamp-1 ${call.failed ? "text-ink" : "text-mid"}`}>{call.summary}</Text>
        {call.failed ? <Text class="shrink-0 text-xs leading-[18px] text-err">{WORDS.failed}</Text> : null}
      </View>
      {call.failed && call.error !== "" ? (
        <Text testID={`${props.testID}:why`} class="-mt-0.5 mb-1 ml-[102px] font-mono text-xs leading-[17px] text-err">
          {call.error}
        </Text>
      ) : null}
    </View>
  );
}

/** Calls of one tool in a row: one line with its first summary and "×N"; a click opens each call. */
function CallsRow(props: {
  readonly rowIndex: number;
  readonly ordinal: number;
  readonly line: Extract<RunLine, { readonly kind: "calls" }>;
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
}) {
  const { line } = props;
  const groupKey = `calls:${props.rowIndex}:${props.ordinal}:${line.key}`;
  return (
    <View class="flex-col">
      <BaseButton
        testID={groupKey}
        expanded={props.open(groupKey)}
        onPress={() => props.toggle(groupKey)}
        class="w-full flex-row items-baseline gap-2.5 rounded-(--radius-6) py-[3px] hover:bg-ink/3 focus-visible:ring-2 focus-visible:ring-now"
      >
        <Text class="w-[92px] shrink-0 text-left text-xs leading-[18px] text-weak line-clamp-1">{line.name}</Text>
        <Text class="min-w-0 flex-1 text-left font-mono text-xs leading-[18px] text-mid line-clamp-1">{line.summary}</Text>
        <Text class="shrink-0 text-xs leading-[18px] tabular-nums text-weak">{`×${line.count}`}</Text>
      </BaseButton>
      {() =>
        props.open(groupKey) ? (
          <View testID={`${groupKey}:open`} class="flex-col">
            {line.calls.map((call) => (
              <CallRow call={call} testID={`call:${props.rowIndex}:${props.ordinal}:${line.key}:${call.key}`} />
            ))}
          </View>
        ) : null
      }
    </View>
  );
}

/** One thought in an opened run: Thinking, then its text three lines tall until clicked. */
function ThinkingRow(props: {
  readonly rowIndex: number;
  readonly ordinal: number;
  readonly line: Extract<RunLine, { readonly kind: "thinking" }>;
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
}) {
  const thoughtKey = `thought:${props.rowIndex}:${props.ordinal}:${props.line.key}`;
  return (
    <BaseButton
      testID={thoughtKey}
      expanded={props.open(thoughtKey)}
      onPress={() => props.toggle(thoughtKey)}
      class="w-full flex-col items-stretch gap-0 rounded-(--radius-8) py-[5px] pb-[6px] focus-visible:ring-2 focus-visible:ring-now"
    >
      <Text class="text-left text-xs leading-[18px] text-weak">{WORDS.thinking}</Text>
      {() => (
        <Text class={`text-left font-(family-name:--font-read) text-[13px] leading-5 text-mid ${props.open(thoughtKey) ? "" : "line-clamp-3"}`}>{props.line.text}</Text>
      )}
    </BaseButton>
  );
}

/** One line of an opened run. */
function RunListRow(props: {
  readonly rowIndex: number;
  readonly ordinal: number;
  readonly line: RunLine;
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
}) {
  const { line } = props;
  if (line.kind === "thinking") return <ThinkingRow rowIndex={props.rowIndex} ordinal={props.ordinal} line={line} open={props.open} toggle={props.toggle} />;
  if (line.kind === "calls") return <CallsRow rowIndex={props.rowIndex} ordinal={props.ordinal} line={line} open={props.open} toggle={props.toggle} />;
  return <CallRow call={line} testID={`call:${props.rowIndex}:${props.ordinal}:${line.key}`} />;
}

/** A refused call, shown with its reason whether its run is folded or not. */
function RefusedBlock(props: {
  readonly rowIndex: number;
  readonly ordinal: number;
  readonly refusal: Run["refusals"][number];
}) {
  const { refusal } = props;
  return (
    <View
      role="status"
      testID={`refused:${props.rowIndex}:${props.ordinal}:${refusal.key}`}
      class="flex-row gap-2.5 rounded-(--radius-16) border border-edge px-3.5 py-2.5"
    >
      <View class="mt-1.5 size-1.5 shrink-0 rounded-full bg-err" />
      <View class="min-w-0 flex-1">
        <View class="flex-row items-baseline gap-2.5">
          <Text class="shrink-0 text-xs leading-[18px] font-semibold text-err">{WORDS.refused}</Text>
          <Text class="shrink-0 text-xs leading-[18px] text-weak">{refusal.name}</Text>
          <Text class="min-w-0 flex-1 font-mono text-xs leading-[18px] text-ink line-clamp-1">{refusal.summary}</Text>
        </View>
        <Text class="mt-0.5 text-[13px] leading-[19px] text-ink">{refusal.reason}</Text>
      </View>
    </View>
  );
}

/** A run of steps between two pieces of the agent's words: one folded line that sticks while its opened list is on screen, and the list in the page's scroll. */
function RunBlock(props: {
  readonly rowIndex: number;
  readonly ordinal: number;
  readonly run: Run;
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
  readonly onFold?: () => void;
}) {
  const { run } = props;
  const runKey = `run:${props.rowIndex}:${props.ordinal}`;
  const words = runWords(run);
  return (
    <View class="w-full gap-2">
      <BaseButton
        testID={runKey}
        expanded={props.open(runKey)}
        style={{ position: "sticky", top: 0, zIndex: 1 }}
        onPress={() => {
          const wasOpen = props.open(runKey);
          props.toggle(runKey);
          if (wasOpen) props.onFold?.();
        }}
        class="-ml-2 h-7 flex-row items-center gap-1.5 rounded-(--radius-6) bg-sheet pr-2.5 pl-1.5 hover:bg-ink/3 focus-visible:ring-2 focus-visible:ring-now"
      >
        <Icon name={props.open(runKey) ? "down" : "right"} color={token("weak")} size={14} />
        <Text class="text-[13px] leading-[18px] tabular-nums text-mid">{words.count}</Text>
        {words.problems.map((problem) => (
          <View class="flex-row items-center gap-1.5">
            <Text class="text-[13px] leading-[18px] text-weak">·</Text>
            <Text class="text-[13px] leading-[18px] tabular-nums text-err">{problem}</Text>
          </View>
        ))}
        {run.latest === undefined ? null : (
          <Text testID={`${runKey}:latest`} class="min-w-0 flex-1 text-left text-[13px] leading-[18px] text-mid line-clamp-1">
            {run.latest}
          </Text>
        )}
      </BaseButton>
      {run.refusals.map((refusal) => (
        <RefusedBlock rowIndex={props.rowIndex} ordinal={props.ordinal} refusal={refusal} />
      ))}
      {() =>
        props.open(runKey) ? (
          <View testID={`${runKey}:list`} class="-ml-px flex-col border-l border-edge py-1 pr-2 pl-[13px]">
            {run.lines.map((line) => (
              <RunListRow rowIndex={props.rowIndex} ordinal={props.ordinal} line={line} open={props.open} toggle={props.toggle} />
            ))}
          </View>
        ) : null
      }
    </View>
  );
}

/** A message's or reply's words and runs of steps, in order. */
function Pieces(props: {
  readonly rowIndex: number;
  readonly pieces: readonly Piece[];
  readonly streaming?: boolean;
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
  readonly onFold?: () => void;
}) {
  return (
    <View class="w-full gap-2.5">
      {props.pieces.map((piece) =>
        piece.kind === "words" ? (
          <Markdown text={piece.text} streaming={props.streaming === true} />
        ) : (
          <RunBlock
            rowIndex={props.rowIndex}
            ordinal={piece.ordinal}
            run={piece.run}
            open={props.open}
            toggle={props.toggle}
            {...(props.onFold === undefined ? {} : { onFold: props.onFold })}
          />
        ),
      )}
    </View>
  );
}

// The line under an agent's reply: Copy on the left, its time and tokens at the right end when known.
function ReplyLine(props: { readonly message: Message }) {
  const stats = replyStats(props.message);
  return (
    <View testID={`reply-line:${props.message.id}`} class="-mt-1 -ml-[7px] flex-row items-center gap-0.5">
      <IconButton
        icon="copy"
        label={WORDS.copy}
        testID={`copy:${props.message.id}`}
        sm
        onPress={() => {
          void Clipboard.writeText(props.message.text);
        }}
      />
      <View class="flex-1" />
      {stats === undefined ? null : (
        <Text testID={`stat:${props.message.id}`} class="text-xs leading-[26px] tabular-nums text-weak">
          {stats}
        </Text>
      )}
    </View>
  );
}

/** One message in the transcript: person right-aligned on fill, session/server full-width on fill (folded after 6 lines), agent unboxed. */
function MessageRow(props: {
  readonly message: Message;
  readonly view: ChatView;
  readonly index: number;
  readonly continued: boolean;
  readonly first: boolean;
  readonly ownerName?: string;
  readonly detail?: Pick<TaskDetail, "brief" | "instructions">;
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
  readonly onFold?: () => void;
}) {
  const { message } = props;
  const kind = speakerKindOf(message);
  if (kind === "note") return <Weak text={message.text} />;

  const split = splitMessageBrief(message, {
    isFirst: props.first,
    isTask: props.view.kind === "task" || props.view.task !== undefined,
    ...(props.detail === undefined ? {} : { detail: props.detail }),
  });
  const brief =
    split.brief === undefined ? null : (
      <BriefFold
        id={message.id}
        added={split.brief}
        open={props.open}
        toggle={props.toggle}
        {...(split.briefFile === undefined ? {} : { file: split.briefFile })}
      />
    );

  if (kind === "person") {
    return (
      <View class="w-full gap-3">
        {brief}
        <View testID={`message:${message.id}`} class="max-w-[490px] self-end gap-1.5 rounded-(--radius-16) bg-fill px-4 py-2.5">
          <Markdown text={split.text} />
          {message.attachments.map((attachment) => (
            <Text class="text-xs text-weak">{attachment.name}</Text>
          ))}
        </View>
      </View>
    );
  }

  if (kind === "session" || kind === "server") {
    const label = senderLabel(message, props.view, props.ownerName) ?? "";
    const fold = foldLongText(split.text);
    const foldKey = `fold:${message.id}`;
    return (
      <View class="w-full gap-3">
        {brief}
        <View testID={`message:${message.id}`} class="w-full gap-[7px]">
          <View class="flex-row items-center gap-2">
            {label === "" ? null : <Text class="text-[13px] leading-[18px] font-semibold text-ink">{label}</Text>}
            <Text class="text-[13px] leading-[18px] tabular-nums text-weak">{formatMessageTime(message.time)}</Text>
          </View>
          <View testID={`bubble:${message.id}`} class="w-full flex-row items-end gap-2 rounded-(--radius-16) bg-fill pt-3 pr-2 pb-2 pl-4">
            <View class="min-w-0 flex-1 gap-1.5">
              {() => <Markdown text={fold.foldable && !props.open(foldKey) ? fold.preview : split.text} />}
              {message.attachments.map((attachment) => (
                <Text class="text-xs text-weak">{attachment.name}</Text>
              ))}
            </View>
            {fold.foldable ? (
              <BaseButton
                testID={foldKey}
                expanded={props.open(foldKey)}
                accessibilityLabel={`${label}, ${formatMessageTime(message.time)}`}
                onPress={() => props.toggle(foldKey)}
                class="size-(--size-control) shrink-0 items-center justify-center rounded-(--radius-8) hover:bg-hov focus-visible:ring-2 focus-visible:ring-now"
              >
                <Icon name={props.open(foldKey) ? "right" : "down"} color={token("weak")} />
              </BaseButton>
            ) : null}
          </View>
        </View>
      </View>
    );
  }

  // Agent message: no box; round mark, name and time shown once per run.
  const label = senderLabel(message, props.view, props.ownerName) ?? WORDS.agent;
  const pieces = messagePieces(message);
  return (
    <View testID={`message:${message.id}`} class="w-full gap-2.5">
      {props.continued ? null : <AgentWho id={message.id} name={label} time={message.time} />}
      <Pieces rowIndex={props.index} pieces={pieces} open={props.open} toggle={props.toggle} {...(props.onFold === undefined ? {} : { onFold: props.onFold })} />
      {message.attachments.map((attachment) => (
        <Text class="text-xs text-weak">{attachment.name}</Text>
      ))}
      <ReplyLine message={message} />
    </View>
  );
}

/** A row of the inverted list that holds the working line, after the last message in the scrolling column. */
type WorkingRow = { readonly kind: "working"; readonly key: string };
type DisplayRow = ChatRow | WorkingRow;

/**
 * The working line of an opened running task: a pulsing `step` dot, the action
 * in `mid`, its object in code in `weak`, and the current step's time in
 * `weak`, after the last message in the reading column. Hidden while words
 * arrive (the caret stands for it) and when the task is not working. Its own
 * clock state keeps its changes from redrawing the list or the rows.
 */
function WorkingLineView(props: {
  readonly task: TaskSummary;
  readonly steps: readonly LiveStep[];
  readonly output: string;
  readonly detail?: Pick<TaskDetail, "links">;
  readonly asking: boolean;
}) {
  const tick = signal(Date.now());
  const timer = setInterval(() => tick.set(Date.now()), 1000);
  cleanup(() => clearInterval(timer));
  const pulse = pulseOpacity(() => props.task.state === "working" && props.output === "" && barPulses(props.task, { asking: props.asking }));
  const current = () => {
    if (props.task.state !== "working" || props.output !== "") return undefined;
    return workingLine({
      task: props.task,
      steps: props.steps,
      output: props.output,
      ...(props.detail === undefined ? {} : { detail: props.detail }),
      now: tick(),
    });
  };
  return (
    <View testID="working-line-wrap" class="w-full">
      {() => {
        const line = current();
        if (line === undefined) return null;
        return (
          <View
            testID="working-line"
            role="status"
            accessible
            accessibilityLabel={line.announce}
            class="h-5 flex-row items-center gap-2 text-[13px] leading-5 text-weak"
          >
            <View testID="working-dot" style={{ opacity: pulse }} class="mx-px size-1.5 shrink-0 rounded-[3px] bg-step" />
            <Text testID="working-word" class="shrink-0 text-mid">
              {line.word}
            </Text>
            {line.object === undefined ? null : (
              <Text testID="working-object" class="min-w-0 shrink font-mono text-xs text-weak line-clamp-1">
                {line.object}
              </Text>
            )}
            {line.time === undefined ? null : (
              <Text testID="working-time" class="shrink-0 tabular-nums text-weak">
                {line.time}
              </Text>
            )}
          </View>
        );
      }}
    </View>
  );
}

/**
 * The chat foot slot (one place for message composer or future docked question):
 * a raised card (`lift` with its shadow, radius 20); clicking anywhere focuses
 * the input; the send button is round, grey while the field is empty and quiet
 * when the view already has a primary Done action.
 */
function ChatFoot(props: {
  readonly agent?: string;
  readonly model?: string;
  readonly context?: Context;
  readonly draft: () => string;
  readonly onChange: (value: string) => void;
  readonly onCompositionChange: (composing: boolean) => void;
  readonly onSend: () => void;
  readonly refusal: () => string | undefined;
  readonly quietSend: boolean;
  readonly columnClass: string;
}) {
  let inputRef: InputRef | undefined;
  const placeholder = props.agent === undefined || props.agent === "" ? WORDS.send : WORDS.messageAgent(props.agent);
  return (
    <View class="shrink-0 px-8 pb-5 pt-2">
      <View class={`w-full self-center gap-1.5 ${props.columnClass}`}>
        <View
          testID="message-field"
          onPress={() => inputRef?.focus()}
          style={{ boxShadow: shadow("soft") }}
          class="rounded-(--radius-20) bg-lift pt-3.5 pr-2.5 pb-2.5 pl-[18px] focus-within:ring-2 focus-within:ring-now"
        >
          <Input
            ref={(el) => {
              inputRef = el;
            }}
            testID="draft"
            multiline
            submitBehavior="submit"
            accessibilityLabel={WORDS.send}
            placeholder={placeholder}
            value={props.draft()}
            onChange={({ value }) => props.onChange(value)}
            onCompositionChange={({ composing }) => props.onCompositionChange(composing)}
            onSubmit={props.onSend}
            class="w-full text-[15px] leading-5 text-ink placeholder:text-weak"
          />
          <View class="mt-3 flex-row items-center gap-1">
            {shortModel(props.model) === "" ? null : (
              <Text testID="model-name" class="mr-1.5 text-[13px] text-weak">
                {shortModel(props.model)}
              </Text>
            )}
            <ContextRing context={props.context} />
            <View class="flex-1" />
            {() => {
              const kind = props.draft().trim() === "" ? "well" : props.quietSend ? "quiet" : "pri";
              return <IconButton icon="send" label={WORDS.send} testID="send" big kind={kind} onPress={props.onSend} />;
            }}
          </View>
        </View>
        {() => {
          const line = props.refusal();
          return line === undefined ? null : <Refusal text={line} />;
        }}
      </View>
    </View>
  );
}

/**
 * How much of the model's context is used: a 14px ring, `faint` with the used
 * share over it in `weak`, in `warn` when nearly used up. Its tooltip and its
 * accessible name say "Context used" and the percentage. Without numbers
 * there is no ring at all.
 */
function ContextRing(props: { readonly context: Context | undefined }) {
  const ring = contextRing(props.context);
  if (ring === undefined) return null;
  const colors = ringTokens(ring);
  return (
    <Image
      testID="context-ring"
      role="image"
      accessibilityLabel={ring.label}
      tooltip={<Text class="text-xs text-ink">{ring.label}</Text>}
      src={contextRingSource(ring.fraction, token(colors.track), token(colors.arc))}
      class="size-3.5"
    />
  );
}

type DetailLoad =
  | { readonly state: "loading" }
  | { readonly state: "loaded"; readonly value: TaskDetail }
  | { readonly state: "failed"; readonly message: string };

/** The top padding of the scrolling page's content, above the big title, in points. */
const CHAT_HEADER_TOP = 18;

/** The chat's own messages once it has any; before it begins, the task's instructions as the chat will show them once it starts. */
function visibleMessages(now: ChatView, loaded: DetailLoad): readonly Message[] {
  if (now.messages.length > 0 || loaded.state !== "loaded") return now.messages;
  return instructionMessages(loaded.value);
}

/**
 * The chat page. It reads the chat, then follows its stream from the read's
 * last event id; the stream reconnects with the last id it saw.
 */
export function ChatPage(props: ChatPageProps) {
  const { client, chat } = props;
  const view = signal<ChatView | undefined>(undefined);
  const detailLoad = signal<DetailLoad>({ state: "loading" });
  const detail = (): TaskDetail | undefined => {
    const now = detailLoad();
    return now.state === "loaded" ? now.value : undefined;
  };
  const dependents = signal<readonly TaskSummary[]>([]);
  const failure = signal<string | undefined>(undefined);
  const live = signal<FollowState>("live");
  const draft = signal("");
  const drafts = useQuestionDrafts();
  const composing = signal(false);
  const sending = signal(false);
  const refusal = signal<string | undefined>(undefined);
  const status = signal<string | undefined>(undefined);
  const scrollOffset = signal(0);
  const titleHeight = signal(0);
  const foldTick = signal(0);
  const foldIndex = signal(0);
  let listRef: ListRef | undefined;
  const stop = new AbortController();
  cleanup(() => stop.abort());

  if (props.onBack !== undefined) {
    const goBack = props.onBack;
    const unbindEsc = keymap.bind("escape", () => goBack());
    const unbindCmdBracket = keymap.bind("mod+[", () => goBack());
    cleanup(() => {
      unbindEsc();
      unbindCmdBracket();
    });
  }

  const change = (next: (now: ChatView) => ChatView): void => view.update((now) => (now === undefined ? now : next(now)));
  const ownerLabel = (owner: Owner): string => props.ownerName?.(owner) ?? owner.id;

  const loadDetail = (taskId: string): void => {
    if (detailLoad().state === "failed") detailLoad.set({ state: "loading" });
    void client.readTask(taskId, stop.signal).then(
      (read) => {
        if (!stop.signal.aborted) detailLoad.set({ state: "loaded", value: read });
      },
      (error: unknown) => {
        if (!stop.signal.aborted) detailLoad.set({ state: "failed", message: messageOf(error) });
      },
    );
    void client.listTasks({ state: "queued" }, stop.signal).then(
      (list) => {
        if (!stop.signal.aborted) dependents.set(waitingForTask(taskId, list?.tasks ?? []));
      },
      () => undefined,
    );
  };

  const loadChat = (): void => {
    failure.set(undefined);
    void client.readChat(chat, stop.signal).then(
      (read) => {
        if (stop.signal.aborted) return;
        view.set(chatView(read));
        if (read.task !== undefined) loadDetail(read.task.id);
        void followChat({
          client,
          chat,
          from: read.lastEventId,
          signal: stop.signal,
          onEvent: (event) => {
            change((now) => applyEvent(now, event));
            if (event.data.type === "question-end") drafts.drop(event.data.question);
            if (event.data.type === "task") loadDetail(event.data.task.id);
          },
          onState: (state) => {
            live.set(state);
            props.onConnectionChange?.(state);
          },
        });
      },
      (error: unknown) => {
        if (!stop.signal.aborted) failure.set(messageOf(error));
      },
    );
  };
  loadChat();

  const controls = useTaskControls({
    task: () => {
      const task = view()?.task;
      if (task === undefined) {
        return {
          id: "",
          owner: { type: "project", id: "" },
          state: "done",
          queue: "",
          chat,
          createdAt: 0,
          updatedAt: 0,
        };
      }
      return task;
    },
    check: () => detail()?.check,
    dependents: () => dependents(),
    client,
    onChange: (changed) => {
      status.set(undefined);
      change((current) => ({ ...current, task: changed }));
      loadDetail(changed.id);
    },
    ...(props.initialRisk === undefined ? {} : { initialRisk: props.initialRisk }),
  });

  const send = async (): Promise<void> => {
    const text = draftToSend(draft(), composing());
    if (text === undefined || sending()) return;
    sending.set(true);
    refusal.set(undefined);
    const wasPending = view()?.task?.state === "pending";
    const agentName = view()?.agent ?? WORDS.agent;
    try {
      const receipt = await client.sendMessage(chat, { text });
      // The page was left while the reply was sent: nothing here is shown any more.
      if (stop.signal.aborted) return;
      draft.set("");
      if (receipt.chat !== chat) {
        // A reply to a done task opened a new task: follow it there, keeping this task's origin.
        props.go({ page: "chat", chat: receipt.chat, ...(props.origin === undefined ? {} : { from: props.origin }) });
        return;
      }
      const sent = receipt.message;
      if (sent !== undefined) change((now) => withSent(now, sent));
      if (wasPending) status.set(WORDS.sentWorkingAgain(agentName));
    } catch (error) {
      if (!stop.signal.aborted) {
        const line = messageOf(error);
        refusal.set(line);
        props.onRefusal?.(line);
      }
    } finally {
      sending.set(false);
    }
  };

  const openReview = (review: Review): void => {
    const task = view()?.task;
    const title = task?.title ?? task?.id ?? chat;
    props.go({
      page: "chat",
      chat: review.id,
      from: {
        page: "task",
        chat,
        title,
        ...(props.origin === undefined ? {} : { from: props.origin }),
      },
    });
  };

  const columnClass = "max-w-(--size-chat-column)";
  // Which briefs, long messages, runs, call groups and thoughts are open.
  const openBlocks = signal<ReadonlySet<string>>(new Set());
  const isOpen = (key: string): boolean => openBlocks().has(key);
  const toggleBlock = (key: string): void =>
    openBlocks.update((now) => {
      const next = new Set(now);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const returnToRun = (listIndex: number): void => {
    foldIndex.set(listIndex);
    foldTick.update((count) => count + 1);
  };

  effect(() => {
    if (foldTick() === 0) return;
    listRef?.scrollToIndex({ index: foldIndex(), viewPosition: 1, animated: false });
  });

  const row = (item: DisplayRow, now: ChatView, listIndex: number) => {
    const owner = now.task === undefined ? undefined : ownerLabel(now.task.owner);
    const taskDetail = detail();
    if (item.kind === "working") {
      const task = now.task;
      if (task === undefined) return null;
      return (
        <View class={`w-full self-center ${columnClass}`}>
          <WorkingLineView
            task={task}
            steps={now.steps}
            output={now.output}
            {...(taskDetail === undefined ? {} : { detail: taskDetail })}
            asking={taskIsAsking(task, { chatQuestions: now.questions })}
          />
        </View>
      );
    }
    if (item.kind === "message") {
      return (
        <View class={`w-full self-center ${columnClass}`}>
          <MessageRow
            message={item.message}
            view={now}
            index={item.index}
            continued={item.continued}
            first={item.first}
            open={isOpen}
            toggle={toggleBlock}
            onFold={() => returnToRun(listIndex)}
            {...(owner === undefined ? {} : { ownerName: owner })}
            {...(taskDetail === undefined ? {} : { detail: taskDetail })}
          />
        </View>
      );
    }
    if (item.kind === "output") {
      return (
        <View testID="output" class={`w-full self-center gap-2.5 ${columnClass}`}>
          <AgentWho name={now.agent ?? WORDS.agent} />
          <Pieces rowIndex={item.index} pieces={item.pieces} streaming open={isOpen} toggle={toggleBlock} onFold={() => returnToRun(listIndex)} />
        </View>
      );
    }
    const { ended } = item;
    const state = ended.reason === "answered" ? WORDS.answered : WORDS.noLongerOpen;
    return (
      <View testID={`ended:${ended.id}`} class={`w-full self-center gap-1 py-1 ${columnClass}`}>
        <Text class="text-sm leading-[21px] text-mid">{ended.text}</Text>
        <Text class="text-base leading-6 font-semibold text-ink">{ended.answer === undefined ? state : `${state}: ${ended.answer}`}</Text>
      </View>
    );
  };

  return (
    <View class="flex-1 min-h-0 flex-col">
      {() => {
        const now = view();
        const task = now?.task;
        if (props.bare === true || (props.onBack === undefined && task === undefined)) return null;
        const scrolled = now !== undefined && scrollOffset() >= CHAT_HEADER_TOP + titleHeight();
        const title = now === undefined ? "" : chatTitle(now);
        const loadedDetail = detailLoad();
        const check = task === undefined || loadedDetail.state !== "loaded" ? undefined : visibleCheck(task, loadedDetail.value.check);
        return (
          <Toolbar
            testID="toolbar"
            line={scrolled}
            actions={task === undefined ? undefined : <View>{() => controls.toolbarActions()}</View>}
          >
            {props.onBack === undefined ? null : <BackButton label={props.backLabel ?? WORDS.back} onPress={props.onBack} />}
            {scrolled ? (
              <View testID="toolbar-task" class="min-w-0 flex-1 flex-row items-center gap-2.5">
                <Text testID="toolbar-title" class="min-w-0 flex-1 text-[14px] leading-[18px] font-semibold text-ink line-clamp-1">
                  {title}
                </Text>
                {task === undefined ? null : <Steps task={task} {...(check === undefined ? {} : { check })} asking={taskIsAsking(task, { chatQuestions: now?.questions ?? [] })} />}
                {task === undefined ? null : (
                  <Text testID="toolbar-state" class="shrink-0 text-[13px] leading-[18px] text-weak">
                    {STATE_WORDS[task.state]}
                  </Text>
                )}
              </View>
            ) : (
              <>
                {props.onBack !== undefined && task !== undefined ? <View class="w-2.5" /> : null}
                {task === undefined ? null : <TaskBreadcrumb owner={ownerLabel(task.owner)} id={task.id} />}
              </>
            )}
          </Toolbar>
        );
      }}
      <View class="flex-1 min-h-0 flex-col">
        {() => {
          const line = failure();
          if (line !== undefined) {
            return (
              <View class={`w-full self-center px-8 pt-5 ${columnClass}`}>
                <LoadFailed testID="chat-error" retryTestID="retry-chat" text={line} onRetry={loadChat} />
              </View>
            );
          }
          const now = view();
          if (now === undefined) {
            return (
              <View class={`w-full self-center px-8 pt-5 ${columnClass}`}>
                <Muted text="…" />
              </View>
            );
          }
          const task = now.task;
          const loadedDetail = detailLoad();
          const check = loadedDetail.state === "loaded" ? loadedDetail.value.check : undefined;
          const review = loadedDetail.state === "loaded" ? loadedDetail.value.review : undefined;
          const took = loadedDetail.state === "loaded" ? checkDuration(loadedDetail.value) : undefined;
          const shownCheck = task === undefined ? undefined : visibleCheck(task, check);
          const deps = dependents();
          const reconnecting = live() === "reconnecting";
          const messageRows = chatRows({ ...now, messages: visibleMessages(now, loadedDetail) });
          const rows: readonly DisplayRow[] =
            task !== undefined && task.state === "working" && now.output === ""
              ? [{ kind: "working", key: "working" }, ...messageRows]
              : messageRows;
          return (
            <List
              ref={(el) => {
                listRef = el;
              }}
              testID="messages"
              class="flex-1 min-h-0"
              contentClass="gap-6 px-8 pt-[18px] pb-3"
              inverted
              onScroll={({ offset }) => scrollOffset.set(offset.y)}
              each={rows}
              keyExtractor={(item) => item.key}
              footer={
                props.bare === true ? undefined : (
                <View testID="chat-header" class={`w-full self-center gap-4 ${columnClass}`}>
                  <View class="gap-[11px]">
                    <View class="min-w-0 flex-row items-center gap-2">
                      <View testID="title-wrap" class="min-w-0 flex-1" onLayout={({ bounds }) => titleHeight.set(bounds.size.height)}>
                        <Title text={chatTitle(now)} />
                      </View>
                      {reconnecting ? <Muted text={WORDS.reconnecting} /> : null}
                    </View>
                    {task === undefined ? null : (
                      <View testID="task">
                        <StateLine task={task} {...(check === undefined ? {} : { check })} asking={taskIsAsking(task, { chatQuestions: now.questions })} />
                        {() => {
                          const note = controls.noticeContent();
                          return note === null ? null : <View class="mt-[26px]">{note}</View>;
                        }}
                        {() => {
                          const line = status();
                          return line === undefined ? null : (
                            <View class="mt-[26px]">
                              <Notice text={line} testID="status-notice" />
                            </View>
                          );
                        }}
                        {loadedDetail.state === "failed" ? (
                          <View class="mt-[26px]">
                            <LoadFailed testID="detail-error" retryTestID="retry-detail" text={loadedDetail.message} onRetry={() => loadDetail(task.id)} />
                          </View>
                        ) : null}
                        {hasTaskMetadata({ ...(shownCheck === undefined ? {} : { check: shownCheck }), ...(review === undefined ? {} : { review }), dependents: deps }) ? (
                          <View class="mt-[26px]">
                            <TaskMetadata
                              {...(shownCheck === undefined ? {} : { check: shownCheck })}
                              {...(took === undefined ? {} : { checkTook: took })}
                              {...(review === undefined ? {} : { review, onOpenReview: openReview })}
                              dependents={deps}
                            />
                          </View>
                        ) : null}
                      </View>
                    )}
                  </View>
                </View>
                )
              }
            >
              {(item, index) => (
                <View class="w-full">
                  {() => {
                    const current = view();
                    return current === undefined ? null : row(item(), current, index());
                  }}
                </View>
              )}
            </List>
          );
        }}
      </View>
      {() => {
        const now = view();
        if (now === undefined || failure() !== undefined) return null;
        if (chatFootKind(now) === "question") {
          return (
            <View testID="question-dock" class="shrink-0 px-8 pt-2 pb-5">
              <View class={`w-full self-center gap-2 ${columnClass}`}>
                {now.questions.map((question) => (
                  <QuestionCard
                    chat={chat}
                    question={question}
                    client={client}
                    text={() => drafts.text(question.id)}
                    picked={() => drafts.picked(question.id)}
                    onText={(value) => drafts.setText(question.id, value)}
                    onPicked={(value) => drafts.setPicked(question.id, value)}
                    onAnswered={(shown) => {
                      drafts.drop(question.id);
                      change((current) => rememberAnswer(current, question.id, shown));
                      if (now.task !== undefined) status.set(WORDS.sentGoesOn(now.agent ?? WORDS.agent));
                    }}
                  />
                ))}
              </View>
            </View>
          );
        }
        return (
          <ChatFoot
            {...(now.agent === undefined ? {} : { agent: now.agent })}
            {...(now.model === undefined ? {} : { model: now.model })}
            {...(now.context === undefined ? {} : { context: now.context })}
            draft={draft}
            onChange={(value) => draft.set(value)}
            onCompositionChange={(state) => composing.set(state)}
            onSend={() => void send()}
            refusal={refusal}
            quietSend={now.task !== undefined && controls.hasPrimaryAction()}
            columnClass={columnClass}
          />
        );
      }}
    </View>
  );
}
