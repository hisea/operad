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
// A task with a chain lists its links under its title (./chain.tsx) and shows one of
// them: its own chat, the chat of the task that ran the link, or what is not a chat.
import { cleanup, Clipboard, computed, effect, Image, keymap, linkedSignal, List, Scroll, signal, Text, token, untracked, View } from "nsh";
import { AgentCircle } from "./agentmark";
import { FILL, fadeIn, openClose, revealed, rules } from "./motion";
import { Button as BaseButton, Input, TextView } from "nsh/base";
import type { TextViewCodeBlock, TextViewRef } from "nsh/base";
import type { InputRef, JSX, ListRef, ScrollRef, ViewRef } from "nsh/types";
import { Mermaid } from "nsh-mermaid";
import type { ChatEvent, Context, Message, OperadClient, Owner, Question, StreamEvent, TaskDetail, TaskLink, TaskSummary } from "../src/api/operad-api";
import { askedApproval, asksSomething, chainFailed, currentLink, kindName, runRows, RUNS_SHOWN, linkCommand, type LinkPill, linkPills, linkRunTime, linkRunTimeChangeIn, linkView, presentLink, reviewOfLink, shownLink } from "../src/logic/chain";
import {
  chatFootKind,
  type ChatFootKind,
  chatRows,
  reuseRows,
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
import { applyEvent, chatView, followChat, rememberAnswer, withoutWaiting, withSettings, withWaiting, type ChatView, type FollowState } from "../src/logic/chatstate";
import { changeOf, chatRefusalLine, type MenuList } from "../src/logic/botmenu";
import type { WaitingActions } from "./waiting";
import { outgoing, replyRuns, turnStartIn } from "../src/logic/botfield";
import { perFrame, type Schedule } from "../src/logic/frames";
import { messageOf } from "../src/logic/host";
import { memoryCard, saveMemoryRefusal } from "../src/logic/memoryhint";
import { barPulses, formatDuration, checkDuration, checksFailed, shortModel, visibleCheck } from "../src/logic/steps";
import { stateIcon } from "../src/logic/stateicon";
import { workingLine, stepElapsedChangeIn, turnElapsedChangeIn, turnLine } from "../src/logic/working";
import { taskIsAsking, waitingForTask } from "../src/logic/tasks";
import { messagePieces, runWords, type CallLine, type LiveStep, type Piece, type Run, type RunLine } from "../src/logic/transcript";
import { messageLineText, serverLineText } from "../src/logic/serverlines";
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
import { scale } from "./scale";
import { StepRuns, type StepRunLine, Approval, LinkImages, LinkLine, LinkOutput, LinkPills, LinkRecordRow } from "./chain";
import { FindingsList } from "./findings";
import { pulseOpacity } from "./pulse";
import { liveClock } from "./liveclock";
import { AT_END, newestOfChat, newestOfText } from "../src/logic/jump";
import { JumpButton, type JumpTarget } from "./jump";
import { jumping } from "./jumping";
import { shadow } from "./raised";
import { noteDetail, noteTasks, openChats, readEnded } from "./taskbook";
import { TaskId } from "./taskid";
import { chippedDocument, chipRenderer, type ChipEnv } from "./taskchip";
import { codeStyle, headingStyle, readStyle } from "./typeface";
import { Button, Icon, IconButton, LoadFailed, Notice, StateMark, Steps, Toolbar, Weak } from "./ui";
import { BotField, ContextRing } from "./composer";
import { SentFiles } from "./sentfiles";
import { addFiles, heldOf, incomingOfDrop } from "./botfiles";
import { takeForSend } from "../src/logic/sendfield";

export interface ChatPageProps {
  readonly client: OperadClient;
  readonly chat: string;
  readonly go: (route: Route) => void;
  readonly ownerName?: (owner: Owner) => string;
  readonly origin?: ChatOrigin;
  /** Where a chip of a project's or a bot's chat goes back to: the page that chat stands on. */
  readonly opensFrom?: ChatOrigin;
  readonly backLabel?: string;
  readonly onBack?: () => void;
  readonly initialRisk?: RiskKind;
  readonly onConnectionChange?: (state: FollowState) => void;
  readonly onRefusal?: (message: string) => void;
  /** An open question of this chat was answered or ended: the app's inbox drops it. */
  readonly onQuestionClosed?: (chat: string, question: string) => void;
  /** No toolbar and no large title of its own: a page that draws its header (the Project board) mounts the chat under it. */
  readonly bare?: boolean;
  /** What stands in place of the messages while the chat has none (a new topic's line). */
  readonly empty?: () => JSX.Element;
  /** The chat of a chain's link inside the opened chain: drawn under the chain's header, with the chain's message field below. */
  readonly inChain?: {
    readonly header: () => JSX.Element;
    /** Whether a question is open here: it takes the place of the chain's message field. */
    readonly onAsking: (asking: boolean) => void;
    /** Whether the chain's message field, or a question docked there, stands under this chat. */
    readonly footBelow: () => boolean;
    /** Where this chat's list is scrolled: the chain's page needs it to know whether its header's pills are in view. */
    readonly onScroll?: (offset: number) => void;
    /** What stands in place of this chat's messages, when the link shows something else: a question open here is still asked under it. */
    readonly body?: () => JSX.Element;
  };
  /** Whether the app knows of an open question of a task, or of the agent of a link of its chain. */
  readonly isAsking?: (task: TaskSummary) => boolean;
  /** A count that moves when this page is opened again while it is open. */
  readonly reset?: () => number;
  /** When the stream's events are shown: the next display frame, unless a test brings its own. */
  readonly schedule?: Schedule;
}

/** The next display frame. */
const nextFrame: Schedule = (run) => {
  const id = requestAnimationFrame(() => run());
  return () => cancelAnimationFrame(id);
};

/** A code block as TextView draws it, highlighted by its language. */
function Code(props: { readonly block: TextViewCodeBlock }) {
  return (
    <View testID="code-block" class="rounded-(--radius-12) bg-fill px-[calc(var(--u)*16)] py-[calc(var(--u)*12)]">
      <TextView
        document={{ blocks: [{ type: "codeBlock", ...props.block }] }}
        classes={{
          codeBlock: "font-mono text-(length:--fs-code-13) leading-[21px] text-ink",
        }}
        styles={{ codeBlock: codeStyle() }}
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

/** How often the page made its parts, for a check of the page to count: an event of the reply makes none of them again. */
export const builds = { list: 0, header: 0, toolbar: 0, foot: 0, rows: 0, actions: 0, notice: 0, strip: 0 };

const shownTexts = new Set<TextViewRef>();

/** What is selected now in the chat's messages, each selection that is not empty (a check of the chat page asks; the app does not). */
export async function selectedTexts(): Promise<readonly string[]> {
  const all = await Promise.all([...shownTexts].map((text) => text.selectedText()));
  return all.filter((text) => text !== "");
}

/** Markdown as the chat shows it: headings, lists, code, mermaid diagrams and review findings. */
export function Markdown(props: { readonly text: string; readonly streaming?: boolean; readonly quiet?: boolean; readonly env?: ChipEnv; readonly rootClass?: string }) {
  const rootClass =
    props.rootClass !== undefined
      ? props.rootClass
      : props.quiet === true
      ? "text-(length:--fs-ui-13) leading-[19px] text-mid"
      : "font-(family-name:--font-read) text-(length:--size-reading) leading-(length:--size-reading-line) text-ink";
  // With the ids of tasks the app holds in the text, the document is read here and those ids are chips in it (the view
  // keeps the blocks that did not change as it does for the text). With none it is the text, as it was (./taskchip.tsx).
  const chipped = chippedDocument(() => props.text, props.streaming === true, props.env);
  return (
    <TextView
      markdown={chipped() === undefined ? props.text : undefined}
      document={chipped()}
      options={{ streaming: props.streaming === true }}
      renderCustom={chipRenderer(props.env)}
      links="report"
      selectable
      ref={(text) => {
        shownTexts.add(text);
        cleanup(() => shownTexts.delete(text));
      }}
      contextMenu={[{ id: "copy" }]}
      classes={{
        root: rootClass,
        paragraph: rootClass,
        heading: "font-(family-name:--font-read) font-semibold text-ink",
        code: "font-mono text-(length:--fs-code-13)",
      }}
      styles={props.quiet === true ? { code: codeStyle() } : { root: readStyle(), paragraph: readStyle(), heading: headingStyle(), code: codeStyle() }}
      renderCodeBlock={(block) => {
        if (props.streaming !== true && isFindings(block)) {
          const parsed = parseFindings(block.code);
          if (parsed !== undefined) return <FindingsList findings={parsed} {...(props.env === undefined ? {} : { env: props.env })} />;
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
  readonly env?: ChipEnv;
}) {
  const key = `brief:${props.id}`;
  let box: ViewRef | undefined;
  return (
    <View ref={(el: ViewRef) => (box = el)} class="gap-[calc(var(--u)*8)]">
      <BaseButton
        testID={key}
        expanded={props.open(key)}
        onPress={() => {
          openClose(box, key, !props.open(key));
          props.toggle(key);
        }}
        style={FILL} class="mx-[calc(var(--u)*-10)] h-(--size-control) flex-row items-center gap-[calc(var(--u)*8)] rounded-(--radius-8) px-[calc(var(--u)*10)] hover:bg-fill focus-visible:ring-2 focus-visible:ring-now"
      >
        <Icon name={props.open(key) ? "down" : "right"} color={token("weak")} size={14} />
        <Text class="text-(length:--fs-ui-13) font-medium text-mid">{WORDS.brief}</Text>
        {props.file === undefined || props.file === "" ? null : <Text style={codeStyle()} class="font-mono text-(length:--fs-code-12) text-weak">{props.file}</Text>}
      </BaseButton>
      {() =>
        props.open(key) ? (
          <View testID={`brief-body:${props.id}`} style={revealed(key)?.style} class="pl-[calc(var(--u)*20)]">
            <Markdown text={props.added} quiet {...(props.env === undefined ? {} : { env: props.env })} />
          </View>
        ) : null
      }
    </View>
  );
}

/** The line above a reply: the agent's mark, in a bot's chat the bot's name, and optional time. */
function AgentWho(props: { readonly id?: string; readonly agent: string; readonly botName?: string; readonly time?: number }) {
  return (
    <View {...(props.id === undefined ? {} : { testID: `who:${props.id}` })} class="mb-[calc(var(--u)*-2)] flex-row items-center gap-[calc(var(--u)*8)]">
      <AgentCircle {...(props.id === undefined ? {} : { testID: `mark:${props.id}` })} agent={props.agent} decorative={props.botName !== undefined} />
      {props.botName === undefined ? null : (
        <Text class="min-w-0 shrink text-(length:--fs-ui-13) leading-[18px] font-semibold text-ink line-clamp-1">{props.botName}</Text>
      )}
      {props.time === undefined ? null : (
        <Text class="text-(length:--fs-ui-13) leading-[18px] tabular-nums text-weak">{formatMessageTime(props.time)}</Text>
      )}
    </View>
  );
}

/** One call of a tool in an opened run: its tool, summary, and for a failure its word and error line. It follows its call as the call changes. */
function CallRow(props: { readonly call: () => CallLine; readonly testID: string }) {
  return (
    <View class="flex-col">
      {() => {
        const call = props.call();
        return (
          <View testID={props.testID} class="flex-row items-baseline gap-[calc(var(--u)*10)] py-[calc(var(--u)*4)]">
            <Text class="w-[calc(var(--u)*92)] shrink-0 text-xs leading-[18px] text-weak line-clamp-1">{call.name}</Text>
            <Text style={codeStyle()} class={`min-w-0 flex-1 font-mono text-(length:--fs-code-12) leading-[18px] line-clamp-1 ${call.failed ? "text-ink" : "text-mid"}`}>{call.summary}</Text>
            {call.failed ? <Text class="shrink-0 text-xs leading-[18px] text-err">{WORDS.failed}</Text> : null}
          </View>
        );
      }}
      {() => {
        const call = props.call();
        return call.failed && call.error !== "" ? (
          <Text style={codeStyle()} testID={`${props.testID}:why`} class="mt-[calc(var(--u)*-2)] mb-[calc(var(--u)*4)] ml-[calc(var(--u)*102)] font-mono text-(length:--fs-code-12) leading-[17px] text-err">
            {call.error}
          </Text>
        ) : null;
      }}
    </View>
  );
}

/** Whether a block is open, as a value that changes only when this block's own state does. */
function opened(open: (key: string) => boolean, key: string): () => boolean {
  return computed(() => open(key));
}

/** Calls of one tool in a row: one line with its first summary and "×N"; a click opens each call. */
function CallsRow(props: {
  readonly rowIndex: number;
  readonly ordinal: number;
  readonly line: () => Extract<RunLine, { readonly kind: "calls" }>;
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
}) {
  const lineKey = untracked(props.line).key;
  const groupKey = `calls:${props.rowIndex}:${props.ordinal}:${lineKey}`;
  const isOpen = opened(props.open, groupKey);
  let box: ViewRef | undefined;
  return (
    <View ref={(el: ViewRef) => (box = el)} class="flex-col">
      <BaseButton
        testID={groupKey}
        expanded={isOpen()}
        onPress={() => {
          openClose(box, groupKey, !isOpen());
          props.toggle(groupKey);
        }}
        style={FILL} class="w-full flex-row items-baseline gap-[calc(var(--u)*10)] rounded-(--radius-6) py-[calc(var(--u)*4)] hover:bg-ink/3 focus-visible:ring-2 focus-visible:ring-now"
      >
        {() => <Text class="w-[calc(var(--u)*92)] shrink-0 text-left text-xs leading-[18px] text-weak line-clamp-1">{props.line().name}</Text>}
        {() => <Text style={codeStyle()} class="min-w-0 flex-1 text-left font-mono text-(length:--fs-code-12) leading-[18px] text-mid line-clamp-1">{props.line().summary}</Text>}
        {() => <Text class="shrink-0 text-xs leading-[18px] tabular-nums text-weak">{`×${props.line().count}`}</Text>}
      </BaseButton>
      {() =>
        isOpen() ? (
          <View testID={`${groupKey}:open`} style={revealed(groupKey)?.style} class="flex-col">
            <Each of={props.line().calls} key={(call) => call.key}>
              {(call) => <CallRow call={call} testID={`call:${props.rowIndex}:${props.ordinal}:${lineKey}:${untracked(call).key}`} />}
            </Each>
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
  readonly line: () => Extract<RunLine, { readonly kind: "thinking" }>;
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
}) {
  const thoughtKey = `thought:${props.rowIndex}:${props.ordinal}:${untracked(props.line).key}`;
  const isOpen = opened(props.open, thoughtKey);
  let box: ViewRef | undefined;
  return (
    <BaseButton
      testID={thoughtKey}
      ref={(el: ViewRef) => (box = el)}
      expanded={isOpen()}
      onPress={() => {
        openClose(box, thoughtKey, !isOpen());
        props.toggle(thoughtKey);
      }}
      class="w-full flex-col items-stretch gap-0 rounded-(--radius-8) py-[calc(var(--u)*4)] focus-visible:ring-2 focus-visible:ring-now"
    >
      <Text class="text-left text-xs leading-[18px] text-weak">{WORDS.thinking}</Text>
      {() => (
        <Text style={[readStyle(), revealed(thoughtKey)?.style]} class={`text-left font-(family-name:--font-read) text-(length:--fs-read-13) leading-5 text-mid ${isOpen() ? "" : "line-clamp-3"}`}>{props.line().text}</Text>
      )}
    </BaseButton>
  );
}

/** One line of an opened run: its kind is part of its key, so it never changes while the line is there. */
function RunListRow(props: {
  readonly rowIndex: number;
  readonly ordinal: number;
  readonly line: () => RunLine;
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
}) {
  const first = untracked(props.line);
  if (first.kind === "thinking") {
    const thought = (): Extract<RunLine, { readonly kind: "thinking" }> => {
      const now = props.line();
      return now.kind === "thinking" ? now : first;
    };
    return <ThinkingRow rowIndex={props.rowIndex} ordinal={props.ordinal} line={thought} open={props.open} toggle={props.toggle} />;
  }
  if (first.kind === "calls") {
    const group = (): Extract<RunLine, { readonly kind: "calls" }> => {
      const now = props.line();
      return now.kind === "calls" ? now : first;
    };
    return <CallsRow rowIndex={props.rowIndex} ordinal={props.ordinal} line={group} open={props.open} toggle={props.toggle} />;
  }
  const call = (): CallLine => {
    const now = props.line();
    return now.kind === "call" ? now : first;
  };
  return <CallRow call={call} testID={`call:${props.rowIndex}:${props.ordinal}:${first.key}`} />;
}

/** A refused call, shown with its reason whether its run is folded or not. */
function RefusedBlock(props: {
  readonly rowIndex: number;
  readonly ordinal: number;
  readonly refusal: () => Run["refusals"][number];
}) {
  const key = untracked(props.refusal).key;
  return (
    <View role="status" testID={`refused:${props.rowIndex}:${props.ordinal}:${key}`} class="flex-row gap-[calc(var(--u)*10)] rounded-(--radius-16) border border-edge px-[calc(var(--u)*16)] py-[calc(var(--u)*12)]">
      <View class="mt-[calc(var(--u)*6)] size-1.5 shrink-0 rounded-full bg-err" />
      {() => {
        const refusal = props.refusal();
        return (
          <View class="min-w-0 flex-1">
            <View class="flex-row items-baseline gap-[calc(var(--u)*10)]">
              <Text class="shrink-0 text-xs leading-[18px] font-semibold text-err">{WORDS.refused}</Text>
              <Text class="shrink-0 text-xs leading-[18px] text-weak">{refusal.name}</Text>
              <Text style={codeStyle()} class="min-w-0 flex-1 font-mono text-(length:--fs-code-12) leading-[18px] text-ink line-clamp-1">{refusal.summary}</Text>
            </View>
            <Text class="mt-[calc(var(--u)*2)] text-(length:--fs-ui-13) leading-[19px] text-ink">{refusal.reason}</Text>
          </View>
        );
      }}
    </View>
  );
}

/** Folds a run whose view is `box`: `fold` closes it. */
type Fold = (box: ViewRef, fold: () => void) => void;

/** A run of steps between two pieces of the agent's words: one folded line that sticks while its opened list is on screen, and the list in the page's scroll. */
function RunBlock(props: {
  readonly rowIndex: number;
  readonly ordinal: number;
  readonly run: () => Run;
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
  readonly onFold?: Fold;
}) {
  const runKey = `run:${props.rowIndex}:${props.ordinal}`;
  const isOpen = opened(props.open, runKey);
  const words = computed(() => runWords(props.run()), {
    equals: (a, b) => a.count === b.count && a.problems.join("|") === b.problems.join("|"),
  });
  const latest = computed(() => props.run().latest);
  let box: ViewRef | undefined;
  return (
    <View ref={(el: ViewRef) => (box = el)} class="w-full gap-[calc(var(--u)*8)]">
      <BaseButton
        testID={runKey}
        expanded={isOpen()}
        style={[FILL, { position: "sticky", top: 0, zIndex: 1 }]}
        onPress={() => {
          const wasOpen = isOpen();
          // Closing keeps the line where it is (`onFold`, which measures it before it folds), so it moves nothing.
          if (wasOpen && props.onFold !== undefined && box !== undefined) {
            props.onFold(box, () => {
              if (untracked(isOpen)) props.toggle(runKey);
            });
            return;
          }
          // Opening moves the height.
          if (!(wasOpen && props.onFold !== undefined)) openClose(box, runKey, !wasOpen);
          props.toggle(runKey);
        }}
        class="ml-[calc(var(--u)*-8)] h-7 flex-row items-center gap-[calc(var(--u)*6)] rounded-(--radius-6) bg-sheet pr-[calc(var(--u)*10)] pl-[calc(var(--u)*6)] hover:bg-ink/3 focus-visible:ring-2 focus-visible:ring-now"
      >
        {() => <Icon name={isOpen() ? "down" : "right"} color={token("weak")} size={14} />}
        {() => <Text class="text-(length:--fs-ui-13) leading-[18px] tabular-nums text-mid">{words().count}</Text>}
        {() =>
          words().problems.map((problem) => (
            <View class="flex-row items-center gap-[calc(var(--u)*6)]">
              <Text class="text-(length:--fs-ui-13) leading-[18px] text-weak">·</Text>
              <Text class="text-(length:--fs-ui-13) leading-[18px] tabular-nums text-err">{problem}</Text>
            </View>
          ))
        }
        {() => {
          const text = latest();
          return text === undefined ? null : (
            <Text testID={`${runKey}:latest`} class="min-w-0 flex-1 text-left text-(length:--fs-ui-13) leading-[18px] text-mid line-clamp-1">
              {text}
            </Text>
          );
        }}
      </BaseButton>
      <Each of={props.run().refusals} key={(refusal) => refusal.key}>
        {(refusal) => <RefusedBlock rowIndex={props.rowIndex} ordinal={props.ordinal} refusal={refusal} />}
      </Each>
      {() =>
        isOpen() ? (
          <View testID={`${runKey}:list`} style={revealed(runKey)?.style} class="-ml-px flex-col border-l border-edge py-[calc(var(--u)*4)] pr-[calc(var(--u)*8)] pl-[calc(var(--u)*12)]">
            <Each of={props.run().lines} key={(line) => `${line.kind}:${line.key}`}>
              {(line) => <RunListRow rowIndex={props.rowIndex} ordinal={props.ordinal} line={line} open={props.open} toggle={props.toggle} />}
            </Each>
          </View>
        ) : null
      }
    </View>
  );
}

const NO_RUN: Run = { steps: 0, failed: 0, refused: 0, lines: [], refusals: [] };

/** The key of a piece in its list: a run by its place among the runs, words by their place. */
function pieceKey(piece: Piece, index: number): string {
  return piece.kind === "run" ? `run:${piece.ordinal}` : `words:${index}`;
}

/** A message's or reply's words and runs of steps, in order; a piece that did not change keeps its views. */
function Pieces(props: {
  readonly rowIndex: number;
  readonly pieces: () => readonly Piece[];
  readonly streaming?: boolean;
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
  readonly onFold?: Fold;
  readonly env?: ChipEnv;
}) {
  return (
    <View class="w-full gap-[calc(var(--u)*10)]">
      <Each of={props.pieces()} key={pieceKey}>
        {(piece) => {
          const first = untracked(piece);
          if (first.kind === "words") {
            const text = (): string => {
              const now = piece();
              return now.kind === "words" ? now.text : first.text;
            };
            return <Markdown text={text()} streaming={props.streaming === true} {...(props.env === undefined ? {} : { env: props.env })} />;
          }
          const run = (): Run => {
            const now = piece();
            return now.kind === "run" ? now.run : NO_RUN;
          };
          return (
            <RunBlock
              rowIndex={props.rowIndex}
              ordinal={first.ordinal}
              run={run}
              open={props.open}
              toggle={props.toggle}
              {...(props.onFold === undefined ? {} : { onFold: props.onFold })}
            />
          );
        }}
      </Each>
    </View>
  );
}

// The line under an agent's reply: Copy on the left, its time and tokens at the right end when known.
function ReplyLine(props: { readonly message: Message }) {
  const stats = replyStats(props.message);
  return (
    <View testID={`reply-line:${props.message.id}`} class="mt-[calc(var(--u)*-4)] ml-[calc(var(--u)*-7)] flex-row items-center gap-[calc(var(--u)*2)]">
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

// The card under a reply whose context reached 75% or 90% (the phone's BotContext boards): how much is used, why to save now, and Save memory.
function MemoryHintCard(props: { readonly message: Message; readonly onSave: () => void }) {
  const card = memoryCard(props.message);
  if (card === undefined) return null;
  return (
    <View testID={`memory-hint:${props.message.id}`} class="flex-row items-center gap-[calc(var(--u)*12)] rounded-(--radius-16) border border-edge py-[calc(var(--u)*10)] pr-[calc(var(--u)*10)] pl-[calc(var(--u)*16)]">
      <View class="min-w-0 flex-1 gap-[calc(var(--u)*2)]">
        <Text class="text-xs leading-[18px] tabular-nums text-weak">{card.used}</Text>
        <Text class="text-(length:--fs-ui-13) leading-[19px] text-ink">{card.line}</Text>
      </View>
      <Button label={WORDS.saveMemory} testID={`save-memory:${props.message.id}`} sm onPress={props.onSave} />
    </View>
  );
}

/** What a row needs of the chat besides its own message: little, and it changes rarely. */
interface RowContext {
  readonly isTask: boolean;
  readonly owner: string;
  /** A bot's chat: the bot's name, shown beside its agent's mark. */
  readonly botName?: string;
  readonly agent?: string;
  /** The task's owner, when the chat is a task's. */
  readonly taskOwner?: string;
  /** How the page names that owner. */
  readonly ownerName?: string;
}

const sameContext = (a: RowContext | undefined, b: RowContext | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.isTask === b.isTask &&
    a.owner === b.owner &&
    a.agent === b.agent &&
    a.botName === b.botName &&
    a.taskOwner === b.taskOwner &&
    a.ownerName === b.ownerName);

/** What the chat's foot shows: the open questions or the message field. */
interface FootState {
  readonly kind: ChatFootKind;
  readonly agent?: string;
  /** A bot's chat: the bot's name, which the message field names instead of the agent. */
  readonly botName?: string;
  readonly model?: string;
  readonly context?: Context;
  readonly questions: readonly Question[];
  readonly hasTask: boolean;
  /** A bot's chat: its message field takes files and has a Stop button. */
  readonly bot: boolean;
}

const sameFoot = (a: FootState | undefined, b: FootState | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.kind === b.kind && a.agent === b.agent && a.botName === b.botName && a.model === b.model && a.context === b.context && a.questions === b.questions && a.hasTask === b.hasTask && a.bot === b.bot);

const labelView = (context: RowContext): Parameters<typeof senderLabel>[1] => ({
  owner: context.owner,
  ...(context.agent === undefined ? {} : { agent: context.agent }),
  ...(context.taskOwner === undefined ? {} : { task: { owner: { id: context.taskOwner } } }),
});

/** One message in the transcript: person right-aligned on fill, session/server full-width on fill (folded after 6 lines), agent unboxed. */
function MessageRow(props: {
  readonly client: OperadClient;
  readonly chat: string;
  readonly message: Message;
  readonly view: RowContext;
  readonly index: number;
  readonly continued: boolean;
  readonly first: boolean;
  readonly ownerName?: string;
  readonly detail?: Pick<TaskDetail, "brief" | "instructions">;
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
  readonly onFold?: Fold;
  readonly env?: ChipEnv;
  /** Save memory, pressed on the card under a reply that carries a memory hint. */
  readonly onSaveMemory: () => void;
}) {
  const { message } = props;
  const kind = speakerKindOf(message);
  if (kind === "note") return <Weak text={messageLineText(message)} />;

  const split = splitMessageBrief(kind === "server" && message.line !== undefined ? { ...message, text: serverLineText(message.line) } : message, {
    isFirst: props.first,
    isTask: props.view.isTask,
    ...(props.detail === undefined ? {} : { detail: props.detail }),
  });
  const brief =
    split.brief === undefined ? null : (
      <BriefFold
        id={message.id}
        added={split.brief}
        open={props.open}
        toggle={props.toggle}
        {...(props.env === undefined ? {} : { env: props.env })}
        {...(split.briefFile === undefined ? {} : { file: split.briefFile })}
      />
    );

  if (kind === "person") {
    return (
      <View class="w-full gap-[calc(var(--u)*12)]">
        {brief}
        <View testID={`message:${message.id}`} class="max-w-[490px] self-end gap-[calc(var(--u)*6)] rounded-(--radius-16) bg-fill px-[calc(var(--u)*16)] py-[calc(var(--u)*10)]">
          <Markdown text={split.text} {...(props.env === undefined ? {} : { env: props.env })} />
          <SentFiles client={props.client} chat={props.chat} message={message} />
        </View>
      </View>
    );
  }

  if (kind === "session" || kind === "server") {
    const label = senderLabel(message, labelView(props.view), props.ownerName) ?? "";
    const fold = foldLongText(split.text);
    const foldKey = `fold:${message.id}`;
    let foldBox: ViewRef | undefined;
    return (
      <View class="w-full gap-[calc(var(--u)*12)]">
        {brief}
        <View testID={`message:${message.id}`} class="w-full gap-[calc(var(--u)*8)]">
          <View class="flex-row items-center gap-[calc(var(--u)*8)]">
            {label === "" ? null : <Text class="text-(length:--fs-ui-13) leading-[18px] font-semibold text-ink">{label}</Text>}
            <Text class="text-(length:--fs-ui-13) leading-[18px] tabular-nums text-weak">{formatMessageTime(message.time)}</Text>
          </View>
          <View testID={`bubble:${message.id}`} ref={(el: ViewRef) => (foldBox = el)} class="w-full flex-row items-end gap-[calc(var(--u)*8)] rounded-(--radius-16) bg-fill pt-[calc(var(--u)*12)] pr-[calc(var(--u)*8)] pb-[calc(var(--u)*8)] pl-[calc(var(--u)*16)]">
            <View class="min-w-0 flex-1 gap-[calc(var(--u)*6)]">
              {() => {
                // The text a person just opened fades in (the rules of motion); the swap itself is the content's.
                const opened = props.open(foldKey);
                const fade = opened ? revealed(foldKey)?.style : undefined;
                return (
                  <View style={fade}>
                    <Markdown text={fold.foldable && !opened ? fold.preview : split.text} {...(props.env === undefined ? {} : { env: props.env })} />
                  </View>
                );
              }}
              <SentFiles client={props.client} chat={props.chat} message={message} />
            </View>
            {fold.foldable ? (
              <BaseButton
                testID={foldKey}
                expanded={props.open(foldKey)}
                accessibilityLabel={WORDS.joined([label, formatMessageTime(message.time)])}
                onPress={() => {
                  openClose(foldBox, foldKey, !props.open(foldKey));
                  props.toggle(foldKey);
                }}
                style={FILL} class="size-(--size-control) shrink-0 items-center justify-center rounded-(--radius-8) hover:bg-hov focus-visible:ring-2 focus-visible:ring-now"
              >
                <Icon name={props.open(foldKey) ? "right" : "down"} color={token("weak")} />
              </BaseButton>
            ) : null}
          </View>
        </View>
      </View>
    );
  }

  // Agent message: no box; round mark, a bot's name and time shown once per run.
  const pieces = messagePieces(message);
  return (
    <View testID={`message:${message.id}`} class="w-full gap-[calc(var(--u)*10)]">
      {props.continued ? null : <AgentWho id={message.id} agent={props.view.agent ?? WORDS.agent} {...(props.view.botName === undefined ? {} : { botName: props.view.botName })} time={message.time} />}
      <Pieces rowIndex={props.index} pieces={() => pieces} open={props.open} toggle={props.toggle} {...(props.onFold === undefined ? {} : { onFold: props.onFold })} {...(props.env === undefined ? {} : { env: props.env })} />
      <SentFiles client={props.client} chat={props.chat} message={message} />
      <ReplyLine message={message} />
      <MemoryHintCard message={message} onSave={props.onSaveMemory} />
    </View>
  );
}

/** What the working line reads of the chat: only its own changes redraw it. */
type WorkingSource = {
  /** A running task, or none: then a turn that began at `turnStartedAt` on the app's clock. */
  readonly task?: TaskSummary;
  readonly turnStartedAt?: number;
  readonly steps: readonly LiveStep[];
  readonly output: string;
  readonly detail?: Pick<TaskDetail, "links">;
  readonly command?: string;
  readonly asking: boolean;
};

/**
 * The working line of an opened running task: a pulsing `step` dot, the action
 * in `mid`, its object in code in `weak`, and the current step's time in
 * `weak`, after the last message in the reading column. Hidden while words
 * arrive (the caret stands for it) and when the task is not working. Its own
 * clock state keeps its changes from redrawing the list or the rows.
 */
function WorkingLineView(props: { readonly source: () => WorkingSource | undefined; readonly now: () => number }) {
  const pulse = pulseOpacity(() => {
    const now = props.source();
    if (now === undefined || now.output !== "") return false;
    return now.task === undefined ? now.turnStartedAt !== undefined : now.task.state === "working" && barPulses(now.task, { asking: now.asking });
  });
  const current = () => {
    const now = props.source();
    if (now === undefined || now.output !== "") return undefined;
    if (now.task === undefined) {
      return now.turnStartedAt === undefined ? undefined : turnLine({ steps: now.steps, output: now.output, startedAt: now.turnStartedAt, now: props.now() });
    }
    if (now.task.state !== "working") return undefined;
    return workingLine({
      task: now.task,
      steps: now.steps,
      output: now.output,
      ...(now.detail === undefined ? {} : { detail: now.detail }),
      ...(now.command === undefined ? {} : { command: now.command }),
      now: props.now(),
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
            class="h-5 flex-row items-center gap-[calc(var(--u)*8)] text-(length:--fs-ui-13) leading-5 text-weak"
          >
            <View testID="working-dot" style={{ opacity: pulse }} class="mx-[calc(var(--u)*2)] size-1.5 shrink-0 rounded-[3px] bg-step" />
            <Text testID="working-word" class="shrink-0 text-mid">
              {line.word}
            </Text>
            {line.object === undefined ? null : (
              <Text testID="working-object" style={codeStyle()} class="min-w-0 shrink font-mono text-(length:--fs-code-12) text-weak line-clamp-1">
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
    <View class="shrink-0 px-[calc(var(--u)*32)] pb-[calc(var(--u)*24)] pt-[calc(var(--u)*8)]">
      <View class={`w-full self-center gap-[calc(var(--u)*6)] ${props.columnClass}`}>
        <View
          testID="message-field"
          onPress={() => inputRef?.focus()}
          style={{ boxShadow: shadow("soft") }}
          class="rounded-(--radius-20) bg-lift pt-[calc(var(--u)*12)] pr-[calc(var(--u)*10)] pb-[calc(var(--u)*10)] pl-[calc(var(--u)*16)] focus-within:ring-2 focus-within:ring-now"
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
            class="mt-[calc(var(--u)*-12)] mb-[calc(var(--u)*-8)] w-full pt-[calc(var(--u)*12)] pb-[calc(var(--u)*8)] text-(length:--fs-ui-15) leading-5 text-ink placeholder:text-weak"
          />
          <View class="mt-[calc(var(--u)*12)] flex-row items-center gap-[calc(var(--u)*4)]">
            {shortModel(props.model) === "" ? null : (
              <Text testID="model-name" class="mr-[calc(var(--u)*6)] text-(length:--fs-ui-13) text-weak">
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

/** The parts of a task's detail the page shows: its check and review, how long the check took, its brief and instructions. */
function shownOfDetail(detail: TaskDetail): unknown {
  const { check, review, links, chain, mayAccept, brief, instructions, instructionMessages, createdAt } = detail;
  return { check, review, links, chain, mayAccept, brief, instructions, instructionMessages, createdAt };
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
  // Where the header's pills end, from the top of the header: the strip stands in their place once they are out of view.
  const chainTop = signal(0);
  const pillsHeight = signal(0);
  // The place in the chat's own list a person left to see another link, put back when they return.
  let savedPlace: { readonly index: number; readonly offset: number } | undefined;
  let choosing = 0;
  let listRef: ListRef | undefined;
  // The button that jumps to the end of the chat's own list (./jump.tsx).
  const jump = jumping();
  effect(() => {
    const now = view();
    if (now !== undefined) jump.arrived(newestOfChat(now));
  });
  const stop = new AbortController();
  cleanup(() => stop.abort());
  openChats.count += 1;
  openChats.chats = [...openChats.chats, chat];
  cleanup(() => {
    openChats.count -= 1;
    const at = openChats.chats.indexOf(chat);
    openChats.chats = openChats.chats.filter((_, index) => index !== at);
  });

  if (props.onBack !== undefined) {
    const goBack = props.onBack;
    const unbindEsc = keymap.bind("escape", () => goBack());
    const unbindCmdBracket = keymap.bind("mod+[", () => goBack());
    cleanup(() => {
      unbindEsc();
      unbindCmdBracket();
    });
  }

  // The tasks the chips of this chat's text show are those the app's lists read; this chat's own task, as the chat has it now, is held too.
  const noteOwnTask = (): void => {
    const task = untracked(view)?.task;
    if (task !== undefined) noteTasks([task]);
  };
  const change = (next: (now: ChatView) => ChatView): void => {
    view.update((now) => (now === undefined ? now : next(now)));
    noteOwnTask();
  };
  // The stream's events that arrive together are one change of the view, once per frame.
  const events = perFrame<StreamEvent<ChatEvent>>(
    (arrived) => change((now) => arrived.reduce(applyEvent, now)),
    props.schedule ?? nextFrame,
  );
  cleanup(() => events.stop());
  const ownerLabel = (owner: Owner): string => props.ownerName?.(owner) ?? owner.id;

  const loadDetail = (taskId: string): void => {
    if (detailLoad().state === "failed") detailLoad.set({ state: "loading" });
    void client.readTask(taskId, stop.signal).then(
      (read) => {
        if (stop.signal.aborted) return;
        noteDetail(read);
        // An answer that differs only in what the page does not show (the state, the time of the last change) changes nothing shown.
        const shown = untracked(detailLoad);
        if (shown.state === "loaded" && JSON.stringify(shownOfDetail(shown.value)) === JSON.stringify(shownOfDetail(read))) return;
        detailLoad.set({ state: "loaded", value: read });
      },
      (error: unknown) => {
        if (!stop.signal.aborted) detailLoad.set({ state: "failed", message: messageOf(error) });
      },
    );
    void client.listTasks({ state: ["queued"] }, stop.signal).then(
      (list) => {
        if (stop.signal.aborted) return;
        const waiting = waitingForTask(taskId, list?.tasks ?? []);
        if (JSON.stringify(untracked(dependents)) !== JSON.stringify(waiting)) dependents.set(waiting);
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
        noteOwnTask();
        if (read.task !== undefined) loadDetail(read.task.id);
        void followChat({
          client,
          chat,
          from: read.lastEventId,
          // A server that tells of waiting messages sends their events to a client that asks.
          ...(read.waiting === undefined ? {} : { include: "waiting" as const }),
          signal: stop.signal,
          onEvent: (event) => {
            events.push(event);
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

  // What the page reads of the chat for one field, as a value that changes only when that field does.
  const loaded = computed(() => view() !== undefined);
  const taskNow = computed(() => view()?.task);

  const controls = useTaskControls({
    task: () => {
      const task = taskNow();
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
    mayAccept: () => detail()?.mayAccept === true,
    dependents: () => dependents(),
    client,
    onChange: (changed) => {
      status.set(undefined);
      change((current) => ({ ...current, task: changed }));
      loadDetail(changed.id);
    },
    ...(props.initialRisk === undefined ? {} : { initialRisk: props.initialRisk }),
  });

  // A bot's message field keeps its text and files by chat, so they are there when the page is opened again.
  const held = heldOf(chat);
  const stopping = signal(false);
  // The message a stop ended the reply to: its reply is over, and the Stop button is a send button again.
  const stoppedAt = signal<string | undefined>(undefined);
  const botNow = (): boolean => untracked(view)?.kind === "bot";
  const running = computed((): boolean => {
    const now = view();
    return now !== undefined && now.kind === "bot" && replyRuns(now, stoppedAt());
  });

  // A turn runs in a chat with no task: the app notes when it saw it begin, on its own clock, until it ends.
  const turnStartedAt = computed((previous: number | null | undefined): number | null => {
    const now = view();
    return now === undefined ? null : turnStartIn(chat, now, stoppedAt(), previous, Date.now());
  });

  const sendBot = async (): Promise<void> => {
    const now = untracked(view);
    const out = outgoing(held.text(), composing(), held.chips());
    if (now === undefined || out === undefined || sending()) return;
    sending.set(true);
    refusal.set(undefined);
    // What is sent leaves the field at once, and comes back only if the server does not take it, the page left or not.
    const putBack = takeForSend(held.text, held.chips, out.uploads);
    try {
      const receipt = await client.sendMessage(chat, { ...(out.text === undefined ? {} : { text: out.text }), ...(out.uploads.length === 0 ? {} : { uploads: out.uploads }) });
      if (stop.signal.aborted) return;
      if (receipt.chat !== chat) {
        props.go({ page: "chat", chat: receipt.chat, ...(props.origin === undefined ? {} : { from: props.origin }) });
        return;
      }
      const sent = receipt.message;
      if (sent !== undefined) change((current) => withSent(current, sent));
      // A message sent while a reply runs waits: it is shown above the field.
      const waits = receipt.waiting;
      if (waits !== undefined) change((current) => withWaiting(current, waits));
    } catch (error) {
      putBack();
      if (!stop.signal.aborted) {
        const line = chatRefusalLine(error);
        refusal.set(line);
        props.onRefusal?.(line);
      }
    } finally {
      sending.set(false);
    }
  };

  /** A refusal of the menu, a command or a waiting message: the server's line under the field; what was asked stays as it was. */
  const refuse = (error: unknown): void => {
    if (stop.signal.aborted) return;
    const line = chatRefusalLine(error);
    refusal.set(line);
    props.onRefusal?.(line);
  };

  /** A choice of the menu holds for this chat only; the page then shows what the server says it runs with. */
  const choose = (list: MenuList, value: string | null): void => {
    refusal.set(undefined);
    client.changeChatSettings(chat, changeOf(list, value), stop.signal).then(
      (settings) => {
        if (!stop.signal.aborted) change((current) => withSettings(current, settings));
      },
      refuse,
    );
  };

  /** /new: a new topic of the bot, opened on its own page. */
  const newChat = (): void => {
    const now = untracked(view);
    if (now === undefined || now.kind !== "bot") return;
    refusal.set(undefined);
    const bot = now.owner;
    client.makeTopic(bot, {}, stop.signal).then((topic) => {
      if (!stop.signal.aborted) props.go({ page: "topic", bot, name: ownerLabel({ type: "bot", id: bot }), chat: topic.chat });
    }, refuse);
  };

  /** /reflect: the bot reflects on its recent chats now; its own chat says when reflecting starts and ends. */
  const review = (): void => {
    const now = untracked(view);
    if (now === undefined || now.kind !== "bot") return;
    refusal.set(undefined);
    client.startReview(now.owner, stop.signal).then(() => undefined, refuse);
  };

  /** What each waiting message's buttons ask; each says whether it was done. */
  const waitingActions: WaitingActions = {
    edit: async (id, text) => {
      refusal.set(undefined);
      try {
        const changed = await client.changeWaiting(chat, id, { text }, stop.signal);
        if (!stop.signal.aborted) change((current) => (current.waiting === undefined ? current : { ...current, waiting: current.waiting.map((one) => (one.id === id ? changed : one)) }));
        return true;
      } catch (error) {
        refuse(error);
        return false;
      }
    },
    withdraw: async (id) => {
      refusal.set(undefined);
      try {
        await client.withdrawWaiting(chat, id, stop.signal);
        if (!stop.signal.aborted) change((current) => withoutWaiting(current, id));
        return true;
      } catch (error) {
        refuse(error);
        return false;
      }
    },
    sendNow: async (id) => {
      refusal.set(undefined);
      try {
        const receipt = await client.sendWaiting(chat, id, stop.signal);
        // Sent, it is one of the chat's messages; if the agent could not take it now, it stays waiting.
        if (receipt.sent && !stop.signal.aborted) change((current) => withSent(current, receipt.message));
        return receipt.sent;
      } catch (error) {
        refuse(error);
        return false;
      }
    },
  };

  /** One stop: a press while the stop is asked for does nothing, and once it is answered the reply is over. */
  const stopReply = async (): Promise<void> => {
    if (stopping()) return;
    stopping.set(true);
    refusal.set(undefined);
    try {
      await client.stopChat(chat, stop.signal);
      const last = untracked(view)?.messages.at(-1);
      if (last !== undefined) stoppedAt.set(last.id);
    } catch (error) {
      if (!stop.signal.aborted) {
        const line = messageOf(error);
        refusal.set(line);
        props.onRefusal?.(line);
      }
    } finally {
      stopping.set(false);
    }
  };

  /** Save memory: the chat's stream brings the person's message and the bot's reply; a refusal says why. */
  let savingMemory = false;
  const saveMemory = async (): Promise<void> => {
    if (savingMemory) return;
    savingMemory = true;
    refusal.set(undefined);
    try {
      await client.saveMemory(chat, stop.signal);
    } catch (error) {
      if (!stop.signal.aborted) {
        const line = saveMemoryRefusal(error, chatRefusalLine(error));
        refusal.set(line);
        props.onRefusal?.(line);
      }
    } finally {
      savingMemory = false;
    }
  };

  const send = async (): Promise<void> => {
    const text = draftToSend(draft(), composing());
    if (text === undefined || sending()) return;
    sending.set(true);
    refusal.set(undefined);
    const wasPending = view()?.task?.state === "pending";
    const agentName = view()?.agent ?? WORDS.agent;
    const putBack = takeForSend(draft);
    try {
      const receipt = await client.sendMessage(chat, { text });
      // The page was left while the reply was sent: nothing here is shown any more.
      if (stop.signal.aborted) return;
      if (receipt.chat !== chat) {
        // A reply to a done task opened a new task: follow it there, keeping this task's origin.
        props.go({ page: "chat", chat: receipt.chat, ...(props.origin === undefined ? {} : { from: props.origin }) });
        return;
      }
      const sent = receipt.message;
      if (sent !== undefined) change((now) => withSent(now, sent));
      if (wasPending) status.set(WORDS.sentWorkingAgain(agentName));
    } catch (error) {
      putBack();
      if (!stop.signal.aborted) {
        const line = chatRefusalLine(error);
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

  // A chip opens its task as a click in a list does, with the way back to this chat (to the page it stands on, for a project's or a bot's chat).
  const chipEnv: ChipEnv = {
    open: (task) => {
      if (task.chat === chat) return;
      if (props.origin === undefined && props.opensFrom !== undefined) {
        props.go({ page: "chat", chat: task.chat, from: props.opensFrom });
        return;
      }
      const own = untracked(taskNow);
      props.go({
        page: "chat",
        chat: task.chat,
        from: { page: "task", chat, title: own?.title ?? own?.id ?? untracked(titleNow), ...(props.origin === undefined ? {} : { from: props.origin }) },
      });
    },
    asking: (task) => props.isAsking?.(task) === true,
    unknown: () => readEnded(client),
  };

  const columnClass = "max-w-(--size-chat-column)";
  // Which briefs, long messages, runs, call groups and thoughts are open.
  const openBlocks = signal<ReadonlySet<string>>(new Set());
  const isOpen = (key: string): boolean => openBlocks().has(key);
  const toggleBlock = (key: string): void => {
    if (!untracked(openBlocks).has(key)) jump.opened();
    openBlocks.update((now) => {
      const next = new Set(now);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Folds a run so that its line stays where it was pressed. A line in its place in the page stays by itself. One that
  // sticks at the top has its run's start above the view, so the list is scrolled to where the line then is.
  const foldRun = (box: ViewRef, listIndex: number, fold: () => void): void => {
    const list = listRef;
    if (list === undefined) {
      fold();
      return;
    }
    void Promise.all([box.measure(), list.measure(), list.measureScrollPosition()]).then(([line, view, place]) => {
      fold();
      if (line === null || view === null || place === null || place.index !== listIndex) return;
      const above = view.pagePosition.y - line.pagePosition.y;
      if (above > 0) list.scrollToIndex({ index: listIndex, viewOffset: above - place.offset, animated: false });
    }, fold);
  };

  // What each part of the page reads of the chat, as a value that changes only when that part does: a stream
  // event that concerns the reply being written leaves the header, the foot and the finished rows alone.
  const titleNow = computed(() => {
    const now = view();
    return now === undefined ? "" : chatTitle(now, now.kind === "bot" ? ownerLabel({ type: "bot", id: now.owner }) : undefined);
  });
  const scrolled = computed(() => loaded() && scrollOffset() >= CHAT_HEADER_TOP + titleHeight());
  const rowContext = computed(
    (): RowContext | undefined => {
      const now = view();
      if (now === undefined) return undefined;
      return {
        isTask: now.kind === "task" || now.task !== undefined,
        owner: now.owner,
        ...(now.agent === undefined ? {} : { agent: now.agent }),
        // A bot's chat is the bot's: its replies carry the bot's name, which follows a rename.
        ...(now.kind === "bot" ? { botName: ownerLabel({ type: "bot", id: now.owner }), ownerName: ownerLabel({ type: "bot", id: now.owner }) } : {}),
        ...(now.task === undefined ? {} : { taskOwner: now.task.owner.id, ownerName: ownerLabel(now.task.owner) }),
      };
    },
    { equals: sameContext },
  );
  // Whether the chat of the chain's shown link has an open question.
  const innerAsking = signal(false);
  // Whether the task waits for an answer: the bars stand still then. A value, so a stream event leaves the header alone.
  const askingNow = computed(() => {
    const task = view()?.task;
    return innerAsking() || (task !== undefined && taskIsAsking(task, { chatQuestions: view()?.questions ?? [] }));
  });
  effect(() => props.inChain?.onAsking((view()?.questions ?? []).length > 0));
  // The opened chain: its detail, the link chosen in its list, and the one shown.
  const chain = computed((): TaskDetail | undefined => {
    const now = detail();
    return props.bare !== true && taskNow()?.progress !== undefined && now?.links !== undefined ? now : undefined;
  });
  // The link whose agent asks is shown when it begins to, and when the page is opened again; another may be chosen after.
  const linkAsks = computed((): boolean => {
    const task = taskNow();
    return askingNow() || (task !== undefined && props.isAsking?.(task) === true);
  });
  const askTurns = computed((previous: { readonly asks: boolean; readonly opened: number; readonly count: number } | undefined) => {
    const asks = linkAsks();
    const opened = props.reset?.() ?? 0;
    const again = previous !== undefined && asks && (!previous.asks || previous.opened !== opened);
    return { asks, opened, count: (previous?.count ?? 0) + (again ? 1 : 0) };
  });
  const askTurn = computed(() => askTurns().count);
  const chosenLink = linkedSignal((): number | undefined => {
    askTurn();
    return undefined;
  });
  const linkNow = computed((): TaskLink | undefined => {
    const now = chain();
    return now === undefined ? undefined : shownLink(now, chosenLink());
  });
  /** What shows the link, as a value that changes only when another view must take its place. */
  const linkBody = computed((): string => {
    const now = chain();
    const link = linkNow();
    if (now === undefined || link === undefined) return "own";
    const shows = linkView(now, link);
    // An open review is read for its questions too.
    if (shows === "review" && link.state === "open" && link.reviewTaskId !== undefined) return `${shows}:${link.number}:${link.reviewTaskId}`;
    return shows === "own" ? shows : shows === "agent" ? `${shows}:${link.number}:${link.taskId ?? ""}` : `${shows}:${link.number}`;
  });
  /** The working line stands under the link that works now, not under an earlier one. */
  const worksHere = (): boolean => {
    const now = chain();
    return now === undefined || linkNow()?.number === presentLink(now)?.number;
  };
  const workingSource = (): WorkingSource | undefined => {
    const now = view();
    if (now === undefined) return undefined;
    if (now.task === undefined) {
      const startedAt = turnStartedAt();
      return typeof startedAt !== "number" || now.questions.length !== 0 ? undefined : { turnStartedAt: startedAt, steps: now.steps, output: now.output, asking: false };
    }
    if (!worksHere()) return undefined;
    const loaded = detail();
    const link = linkNow();
    const command = loaded === undefined || link === undefined ? undefined : linkCommand(loaded, link);
    return {
      task: now.task,
      steps: now.steps,
      output: now.output,
      ...(loaded === undefined ? {} : { detail: loaded }),
      ...(command === undefined ? {} : { command }),
      asking: askingNow(),
    };
  };
  const chatTimeChangeIn = (at: number): number | undefined => {
    let best: number | undefined;
    const take = (delay: number | undefined): void => {
      if (delay !== undefined && (best === undefined || delay < best)) best = delay;
    };
    const detailNow = chain();
    const link = linkNow();
    if (detailNow !== undefined && link !== undefined) take(linkRunTimeChangeIn(detailNow, link, at));
    const source = workingSource();
    if (source?.turnStartedAt !== undefined && source.output === "") take(turnElapsedChangeIn(source.turnStartedAt, at));
    else if (source?.task?.state === "working" && source.output === "" && source.detail !== undefined) {
      take(stepElapsedChangeIn(source.detail, at));
    }
    return best;
  };
  const runningNow = liveClock(
    () => chatTimeChangeIn(Date.now()) !== undefined,
    chatTimeChangeIn,
  );
  // A question that was open and is not now was answered here or ended: say so once for each.
  let openQuestions: readonly string[] = [];
  effect(() => {
    const ids = (view()?.questions ?? []).map((question) => question.id);
    const closed = openQuestions.filter((id) => !ids.includes(id));
    openQuestions = ids;
    if (view() === undefined) return;
    for (const id of closed) untracked(() => props.onQuestionClosed?.(chat, id));
  });
  const foot = computed(
    (): FootState | undefined => {
      const now = view();
      if (now === undefined) return undefined;
      return { kind: chatFootKind(now), questions: now.questions, hasTask: now.task !== undefined, bot: now.kind === "bot", ...(now.kind === "bot" ? { botName: ownerLabel({ type: "bot", id: now.owner }) } : {}), ...(now.agent === undefined ? {} : { agent: now.agent }), ...(now.model === undefined ? {} : { model: now.model }), ...(now.context === undefined ? {} : { context: now.context }) };
    },
    { equals: sameFoot },
  );
  // The rows of the list: a row that shows what it showed is the same object, so its views stay.
  const rows = computed((previous: readonly ChatRow[] | undefined): readonly ChatRow[] => {
    const now = view();
    if (now === undefined) return [];
    return reuseRows(previous ?? [], chatRows({ ...now, messages: visibleMessages(now, detailLoad()) }, { turn: turnStartedAt() !== null }));
  });
  /** Nothing is said in the chat yet and nothing waits: a page with an `empty` shows it in place of the list. */
  const nothingSaid = computed((): boolean => rows().length === 0);
  // The list reads from the top: the oldest row first, the newest at the end, where it opens.
  const ordered = computed((): readonly ChatRow[] => [...rows()].reverse());

  /** A finished message, or an ended question: made once and made again only when its own row changes. */
  const staticRow = (item: () => ChatRow, listIndex: () => number) => (
    <>
      {() => {
        const current = item();
        if (current.kind === "working") {
          return (
            <View class={`w-full self-center ${columnClass}`}>
              <WorkingLineView source={workingSource} now={runningNow} />
            </View>
          );
        }
        if (current.kind === "begin") {
          return (
            <View testID="session-begins" class={`w-full flex-row items-center gap-[calc(var(--u)*12)] self-center ${columnClass}`}>
              <View class="h-px flex-1 bg-edge" />
              <Text class="text-xs text-weak">{WORDS.newChat}</Text>
              <View class="h-px flex-1 bg-edge" />
            </View>
          );
        }
        const context = rowContext();
        if (context === undefined) return null;
        builds.rows += 1;
        if (current.kind === "message") {
          const taskDetail = current.first ? detail() : undefined;
          return (
            <View class={`w-full self-center ${columnClass}`}>
              <MessageRow
                client={client}
                chat={chat}
                message={current.message}
                view={context}
                index={current.index}
                continued={current.continued}
                first={current.first}
                open={isOpen}
                toggle={toggleBlock}
                onFold={(box, fold) => foldRun(box, untracked(listIndex), fold)}
                onSaveMemory={() => void saveMemory()}
                env={chipEnv}
                {...(context.ownerName === undefined ? {} : { ownerName: context.ownerName })}
                {...(taskDetail === undefined ? {} : { detail: taskDetail })}
              />
            </View>
          );
        }
        if (current.kind === "output") return null;
        const { ended } = current;
        const line = WORDS.questionEnded(ended.reason === "answered", ended.answer);
        return (
          <View testID={`ended:${ended.id}`} class={`w-full self-center gap-[calc(var(--u)*4)] py-[calc(var(--u)*4)] ${columnClass}`}>
            <Text class="text-sm leading-[21px] text-mid">{ended.text}</Text>
            <Text class="text-base leading-6 font-semibold text-ink">{line}</Text>
          </View>
        );
      }}
    </>
  );

  /** The reply being written: made once, its pieces follow it as it grows. */
  const outputRow = (item: () => ChatRow, first: Extract<ChatRow, { readonly kind: "output" }>, listIndex: () => number) => {
    const pieces = (): readonly Piece[] => {
      const current = item();
      return current.kind === "output" ? current.pieces : first.pieces;
    };
    return (
      <View testID="output" class={`w-full self-center gap-[calc(var(--u)*10)] ${columnClass}`}>
        {() => {
          const context = rowContext();
          return <AgentWho agent={context?.agent ?? WORDS.agent} {...(context?.botName === undefined ? {} : { botName: context.botName })} />;
        }}
        <Pieces rowIndex={first.index} pieces={pieces} streaming open={isOpen} toggle={toggleBlock} onFold={(box, fold) => foldRun(box, untracked(listIndex), fold)} env={chipEnv} />
      </View>
    );
  };

  /** The links of an opened chain and the line of the shown one, with the images it made. */
  const chainHead = (): JSX.Element => {
    const made = computed((): number | undefined => {
      const link = linkNow();
      const now = chain();
      if (now === undefined || link === undefined || link.state === "open" || link.endedAt === undefined) return undefined;
      const shows = linkView(now, link);
      return shows === "own" || shows === "agent" ? link.number : undefined;
    });
    return (
      <View testID="chain" onLayout={({ bounds }) => chainTop.set(bounds.origin.y)} class="mt-[calc(var(--u)*12)] gap-[calc(var(--u)*12)]">
        <LinkPills
          pills={pillsOf}
          shown={() => linkNow()?.kind}
          onChoose={chooseLink}
          onSize={({ height }) => pillsHeight.set(height)}
        />
        {() => (hasRuns() ? runsView() : null)}
        {() => {
          const now = chain();
          const link = linkNow();
          const task = taskNow();
          if (now === undefined || link === undefined || task === undefined) return null;
          const person = linkView(now, link) === "person";
          const waits = person && link.state === "open" ? WORDS.waitingForApproval(kindName(link.kind)) : person && link.state === "passed" ? WORDS.approvedByYou : undefined;
          return (
            <LinkLine
              id={`${task.id}-${link.number}`}
              command={linkCommand(now, link)}
              note={waits ?? (() => linkRunTime(now, link, link.state === "open" ? runningNow() : 0))}
            />
          );
        }}
        {() => {
          const number = made();
          const task = untracked(taskNow);
          return number === undefined || task === undefined ? null : <LinkImages client={client} task={task.id} number={number} />;
        }}
      </View>
    );
  };

  /** The pills of the header and of the strip: one list, one shown one. */
  const pillsOf = (): readonly LinkPill[] => {
    const now = chain() ?? { links: [] };
    const task = taskNow();
    return !hasChain() || task === undefined ? [] : linkPills(task, now);
  };
  // The steps whose runs are open, kept while the task is open on the page.
  const runsOpen = signal<ReadonlySet<string>>(new Set());
  const shownKind = computed(() => linkNow()?.kind);
  const hasRuns = computed(() => linkNow() !== undefined);
  let panelRef: ScrollRef | undefined;
  /** The runs of the shown step, newest first, as the rows draw them. */
  const runLines = computed((): readonly StepRunLine[] => {
    const now = chain();
    const task = taskNow();
    const kind = shownKind();
    const shown = linkNow();
    if (now === undefined || task === undefined || kind === undefined || shown === undefined) return [];
    const clock = shown.state === "open" ? runningNow() : 0;
    const own = linkView(now, shown) === "own";
    return runRows(now, kind, clock).map((row): StepRunLine => ({
      key: row.key,
      icon: row.icon,
      id: `${task.id}-${row.number}`,
      ...(row.result === undefined ? {} : { result: row.result }),
      // A run is red when its state says it failed, whatever it found, the shown run as the others.
      failed: row.failed,
      ...(row.took === undefined ? {} : { took: row.took }),
      at: row.startedAt,
      current: row.number === shown.number && row.round === row.rounds - 1,
      // A run in the chat of the page is read there: the chat goes to where it began.
      press: () => (own && row.number === shown.number ? goToRound(row.startedAt) : chooseLink(row.number)),
    }));
  });
  const runsAreOpen = (): boolean => {
    const kind = shownKind();
    return kind !== undefined && runsOpen().has(kind);
  };
  /** How many rows stand under the pills: the shown run alone while closed, the latest five and the line of how many when open. */
  const runRowsShown = computed(() => {
    const count = runLines().length;
    return count <= 1 ? count : runsAreOpen() ? Math.min(count, RUNS_SHOWN) + (count > RUNS_SHOWN ? 1 : 0) : 1;
  });
  // A row that comes above what the person reads in the link's page pushes it down: the page goes down with it.
  let rowsBefore = 0;
  effect(() => {
    const count = runRowsShown();
    const added = count - rowsBefore;
    rowsBefore = count;
    if (added <= 0 || untracked(scrollOffset) <= 0 || panelRef === undefined) return;
    panelRef.scrollTo({ y: untracked(scrollOffset) + (added * 30 * untracked(scale)) / 100, animated: false });
  });
  /** To the first message of a round of the step that works in the chat. */
  const goToRound = (start: number): void => {
    // The list runs from the oldest message: the round starts at the first one that is not before it.
    const at = untracked(ordered).findIndex((row) => row.kind === "message" && row.message.time >= start);
    if (at >= 0) listRef?.scrollToIndex({ index: at, viewPosition: 0, animated: false });
  };
  const runsView = (): JSX.Element => (
    <StepRuns
      agent={shortModel(untracked(taskNow)?.model)}
      open={runsAreOpen}
      scrollOffset={() => untracked(scrollOffset)}
      onToggle={() => {
        const kind = untracked(shownKind);
        if (kind === undefined) return;
        runsOpen.update((now) => {
          const next = new Set(now);
          if (next.has(kind)) next.delete(kind);
          else next.add(kind);
          return next;
        });
      }}
      lines={runLines}
    />
  );
  /** A press on a link: its page starts at its top; the chat's own list keeps the place it was left at. */
  const chooseLink = (number: number): void => {
    // A press on the link already shown changes nothing: the offset, the saved place and the strip stay.
    if (linkNow()?.number === number) return;
    const fromChat = linkBody() === "own";
    const apply = (): void => {
      const now = chain();
      // The present link is followed as the chain goes on; another one stays.
      chosenLink.set(now !== undefined && presentLink(now)?.number === number ? undefined : number);
      scrollOffset.set(0);
      // The chat's list stays as it is: there is nothing to put back. Coming back to it, the new list takes the place, maybe after this.
      if (fromChat && linkBody() === "own") savedPlace = undefined;
    };
    const list = listRef;
    if (linkBody() !== "own" || list === undefined) {
      apply();
      return;
    }
    choosing += 1;
    const turn = choosing;
    void list.measureScrollPosition().then(
      (place) => {
        if (turn !== choosing) return;
        // A person at the end comes back to the end, with what came since; one who was reading comes back to the place.
        savedPlace = jump.distance() <= AT_END ? undefined : (place ?? undefined);
        apply();
      },
      () => {
        if (turn === choosing) apply();
      },
    );
  };
  const header = () => (
    <View testID="chat-header" class={`w-full self-center gap-[calc(var(--u)*16)] ${columnClass}`}>
      <View class="gap-[calc(var(--u)*12)]">
        <View class="min-w-0 flex-row items-center gap-[calc(var(--u)*8)]">
          <View testID="title-wrap" class="min-w-0 flex-1" onLayout={({ bounds }) => titleHeight.set(bounds.size.height)}>
            {() => <Title text={titleNow()} />}
          </View>
          {() => (live() === "reconnecting" ? <Muted text={WORDS.reconnecting} /> : null)}
        </View>
        {() => {
          const task = taskNow();
          if (task === undefined) return null;
          builds.header += 1;
          const loadedDetail = detailLoad();
          const check = loadedDetail.state === "loaded" ? loadedDetail.value.check : undefined;
          const review = loadedDetail.state === "loaded" ? loadedDetail.value.review : undefined;
          const took = loadedDetail.state === "loaded" ? checkDuration(loadedDetail.value) : undefined;
          const chained = hasChain();
          // A chain says in its links what was checked and reviewed; only a check of the merged content has none.
          const shownCheck = !chained || (check?.passed === false && check.current && currentLink(task) === undefined) ? visibleCheck(task, check) : undefined;
          const ownReview = chained && loadedDetail.state === "loaded" && loadedDetail.value.links?.some((link) => link.reviewTaskId === review?.id) === true ? undefined : review;
          const deps = dependents();
          return (
            <View testID="task">
              <StateLine task={task} {...(check === undefined ? {} : { check })} asking={askingNow()} />
              {() => {
                builds.notice += 1;
                const note = controls.noticeContent();
                return note === null ? null : <View class="mt-[calc(var(--u)*24)]">{note}</View>;
              }}
              {() => {
                const line = status();
                return line === undefined ? null : (
                  <View class="mt-[calc(var(--u)*24)]">
                    <Notice text={line} testID="status-notice" />
                  </View>
                );
              }}
              {loadedDetail.state === "failed" ? (
                <View class="mt-[calc(var(--u)*24)]">
                  <LoadFailed testID="detail-error" retryTestID="retry-detail" text={loadedDetail.message} onRetry={() => loadDetail(task.id)} />
                </View>
              ) : null}
              {hasTaskMetadata({ ...(shownCheck === undefined ? {} : { check: shownCheck }), ...(ownReview === undefined ? {} : { review: ownReview }), dependents: deps }) ? (
                <View class="mt-[calc(var(--u)*24)]">
                  <TaskMetadata
                    taskId={task.id}
                    env={chipEnv}
                    {...(shownCheck === undefined ? {} : { check: shownCheck })}
                    {...(took === undefined ? {} : { checkTook: took })}
                    {...(ownReview === undefined ? {} : { review: ownReview, onOpenReview: openReview })}
                    dependents={deps}
                  />
                </View>
              ) : null}
              {() => {
                const read = loadedDetail.state === "loaded" ? loadedDetail.value : undefined;
                const asked = askedApproval(read);
                const openPerson = read?.links?.some((link) => link.state === "open" && link.asks !== undefined) === true;
                if (task.state !== "pending" || asked === undefined || !asksSomething(asked) || openPerson) return null;
                return (
                  <View testID="task-approval" class="mt-[calc(var(--u)*24)]">
                    <Approval client={client} task={task.id} asks={asked} env={chipEnv} />
                  </View>
                );
              }}
            </View>
          );
        }}
        {() => (hasChain() ? chainHead() : null)}
      </View>
    </View>
  );
  // A chain is there when the task has its steps (`progress`), also before the first link exists.
  const hasChain = computed(() => props.bare !== true && taskNow()?.progress !== undefined);
  // The strip's room: its row, the pills in it, and the state word's own width; the word goes when it does not fit beside the pills.
  const stripWidth = signal(0);
  const stripPills = signal(0);
  const stateWord = signal(0);
  const wordFits = computed(() => {
    const unit = scale() / 100;
    return stripWidth() === 0 || stripPills() + (12 + 16 + 6) * unit + stateWord() <= stripWidth();
  });
  /** The task's state at the strip's right end: its icon and its word, the word alone left out when there is no room. */
  const stateNow = computed(() => taskNow()?.state);
  const stripState = (): JSX.Element => (
    <>
      {() => {
        const state = stateNow();
        if (state === undefined) return null;
        return (
      <View testID="strip-state" accessible accessibilityLabel={STATE_WORDS[state]} class="shrink-0 flex-row items-center gap-[calc(var(--u)*6)]">
        {() => {
          const now = taskNow();
          if (now === undefined) return null;
          const loadedDetail = detailLoad();
          const check = loadedDetail.state === "loaded" ? loadedDetail.value.check : undefined;
          return <StateMark icon={stateIcon(now, { checksFailed: checksFailed(now, check) || chainFailed(now) })} />;
        }}
        <Text testID="strip-state-measure" class="absolute text-(length:--fs-ui-13) leading-[18px] text-mid opacity-0" onLayout={({ bounds }) => stateWord.set(bounds.size.width)}>
          {() => STATE_WORDS[taskNow()?.state ?? "working"]}
        </Text>
        {() => (wordFits() ? <Text testID="strip-state-word" class="text-(length:--fs-ui-13) leading-[18px] text-mid">{STATE_WORDS[taskNow()?.state ?? "working"]}</Text> : null)}
      </View>
        );
      }}
    </>
  );
  // Whether the strip was left out while the page was read: only then does it come in with a fade (the person scrolled to it).
  let stripWasHidden = false;
  // The header's pills have left the view: the strip stands under the toolbar. A value, so a scroll step that does not cross it builds nothing.
  const stripShown = computed(
    () => props.bare !== true && props.inChain === undefined && loaded() && hasChain() && scrollOffset() >= (CHAT_HEADER_TOP * scale()) / 100 + chainTop() + pillsHeight(),
  );

  /** The shown link when no chat shows it, under the header in one scroll: its commands' output, its approval or its findings, else its record. */
  const linkPanel = (): JSX.Element => {
    const ended = untracked(linkNow);
    const task = untracked(taskNow);
    const now = untracked(chain);
    if (ended === undefined || task === undefined || now === undefined) return null;
    const shows = linkView(now, ended);
    const page = jumping();
    const box = jumping();
    // The page of a link opens at its top, unlike a chat.
    page.placed({ offset: 0 });
    let boxToEnd = (): void => undefined;
    const targets: readonly JumpTarget[] = [
      { jump: page, toEnd: () => panelRef?.scrollToEnd({ animated: false }) },
      { jump: box, toEnd: () => boxToEnd() },
    ];
    return (
      <View class="relative flex-1 min-h-0 flex-col">
      <Scroll
        ref={(el) => {
          panelRef = el;
        }}
        testID="link-scroll"
        class="flex-1 min-h-0" contentClass="w-full"
        onScroll={(event) => {
          scrollOffset.set(event.offset.y);
          page.scrolled(event);
        }}
        onLayout={({ bounds }) => page.placed({ viewport: bounds.size.height })}>
        {/* The whole content: how high it is says where its end stands. */}
        <View class="w-full gap-[calc(var(--u)*24)] px-[calc(var(--u)*32)] pt-[calc(var(--u)*16)] pb-[calc(var(--u)*12)]" onLayout={({ bounds }) => page.placed({ content: bounds.size.height })}>
        {header()}
        <View testID={`link-panel:${shows}`} class={`w-full self-center gap-[calc(var(--u)*16)] ${columnClass}`}>
          {shows === "exec" ? <LinkOutput client={client} task={task.id} link={linkNow} record={(link) => <LinkRecordRow detail={now} link={link} now={runningNow} />} tail={{ jump: box, bind: (toEnd) => (boxToEnd = toEnd) }} /> : null}
          {() => {
            const link = linkNow();
            if (link === undefined || shows === "exec") return null;
            const { asks } = link;
            if (shows === "person" && asksSomething(asks)) return <Approval client={client} task={task.id} asks={asks} env={chipEnv} />;
            const review = shows === "review" ? reviewOfLink(link) : undefined;
            return review === undefined ? <LinkRecordRow detail={chain() ?? now} link={link} now={runningNow} /> : <TaskMetadata taskId={task.id} review={review} onOpenReview={openReview} env={chipEnv} />;
          }}
          <WorkingLineView source={workingSource} now={runningNow} />
        </View>
        </View>
      </Scroll>
      <JumpButton targets={() => targets} field={fieldBelow} />
      </View>
    );
  };

  /** Whether something stands under the list: the message field, or a question docked there. */
  const fieldBelow = (): boolean => {
    if (props.inChain !== undefined) return foot()?.kind === "question" || props.inChain.footBelow();
    const now = foot();
    return now !== undefined && failure() === undefined && !(innerAsking() && now.kind !== "question");
  };
  return (
    <View
      class="relative flex-1 min-h-0 flex-col"
      onFileDrop={(drop) => {
        if (!botNow()) return;
        void incomingOfDrop(drop).then((found) => addFiles(client, chat, found));
      }}
    >
      {() => {
        if (props.bare === true || (props.onBack === undefined && taskNow() === undefined)) return null;
        builds.toolbar += 1;
        const task = taskNow();
        const isScrolled = scrolled();
        // The strip under the toolbar says what the steps and the state say, and the hairline is below it.
        const striped = stripShown();
        const chained = hasChain();
        const title = titleNow();
        const loadedDetail = detailLoad();
        const check = task === undefined || loadedDetail.state !== "loaded" ? undefined : visibleCheck(task, loadedDetail.value.check);
        return (
          <Toolbar
            edge
            testID="toolbar"
            line={isScrolled && !striped}
            actions={task === undefined ? undefined : <View>
                {() => {
                  builds.actions += 1;
                  return controls.toolbarActions();
                }}
              </View>}
          >
            {props.onBack === undefined ? null : <BackButton edge label={props.backLabel ?? WORDS.back} onPress={props.onBack} />}
            {isScrolled ? (
              <View testID="toolbar-task" class="min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*10)]">
                <Text testID="toolbar-title" class="min-w-0 shrink-[100] text-(length:--fs-ui-14) leading-[18px] font-semibold text-ink line-clamp-1">
                  {title}
                </Text>
                {task === undefined ? null : <TaskId id={task.id} slot={`toolbar:${task.id}`} />}
                {task === undefined || chained ? null : (
                  <View class="min-w-0 shrink overflow-hidden">
                    <Steps task={task} {...(check === undefined ? {} : { check })} asking={askingNow()} />
                  </View>
                )}
                {task === undefined || chained ? null : (
                  <Text testID="toolbar-state" class="shrink-0 text-(length:--fs-ui-13) leading-[18px] text-weak">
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
      {() => {
        if (!stripShown()) {
          // Seen hidden with the page read: what makes it come is a person's scroll, not the page's own opening at its end.
          if (untracked(loaded)) stripWasHidden = true;
          return null;
        }
        builds.strip += 1;
        const fade = stripWasHidden ? fadeIn("strip", rules().strip.fadeMs) : undefined;
        stripWasHidden = false;
        // Over the list, not in its place: what is under it does not move when it comes or goes.
        return (
          <View testID="link-strip" style={fade?.style} class="absolute top-(--size-toolbar) right-0 left-0 z-10 border-b border-edge bg-sheet px-[calc(var(--u)*32)] pb-[calc(var(--u)*12)]">
            <View class={`w-full flex-row items-center gap-[calc(var(--u)*12)] self-center ${columnClass}`} onLayout={({ bounds }) => stripWidth.set(bounds.size.width)}>
              <View class="min-w-0 flex-1 flex-row">
                <LinkPills pills={pillsOf} shown={() => linkNow()?.kind} onChoose={chooseLink} onSize={({ width }) => stripPills.set(width)} strip />
              </View>
              {stripState()}
            </View>
          </View>
        );
      }}
      <View class="flex-1 min-h-0 flex-col">
        {() => {
          if (props.inChain?.body !== undefined) return props.inChain.body();
          const line = failure();
          if (line !== undefined) {
            return (
              <View class={`w-full self-center px-[calc(var(--u)*32)] pt-[calc(var(--u)*20)] ${columnClass}`}>
                <LoadFailed testID="chat-error" retryTestID="retry-chat" text={line} onRetry={loadChat} />
              </View>
            );
          }
          if (!loaded()) {
            return (
              <View class={`w-full self-center px-[calc(var(--u)*32)] pt-[calc(var(--u)*20)] ${columnClass}`}>
                <Muted text="…" />
              </View>
            );
          }
          const body = linkBody();
          if (body !== "own") {
            innerAsking.set(false);
            const inner = body.split(":").slice(2).join(":");
            if (inner === "") return linkPanel();
            // The link's own chat, read from the task that ran it, under this page's header.
            return (
              <ChatPage
                client={client}
                chat={inner}
                go={props.go}
                bare
                inChain={{ header, footBelow: fieldBelow, onAsking: (asking) => innerAsking.set(asking), onScroll: (offset) => scrollOffset.set(offset), ...(body.startsWith("review:") ? { body: linkPanel } : {}) }}
                {...(props.ownerName === undefined ? {} : { ownerName: props.ownerName })}
                {...(props.onQuestionClosed === undefined ? {} : { onQuestionClosed: props.onQuestionClosed })}
                {...(props.schedule === undefined ? {} : { schedule: props.schedule })}
              />
            );
          }
          if (props.empty !== undefined && nothingSaid()) return props.empty();
          builds.list += 1;
          // The list is made once: events change `rows`, and the rows that did not change are not made again.
          return (
            <View class="relative flex-1 min-h-0 flex-col">
            <List
              ref={(el) => {
                listRef = el;
                // Back from another link: the place in the chat is where it was left.
                const place = savedPlace;
                savedPlace = undefined;
                jump.remade(place !== undefined);
                if (place !== undefined) el.scrollToIndex({ index: place.index, viewOffset: -place.offset, animated: false });
              }}
              testID="messages"
              class="flex-1 min-h-0"
              contentClass="gap-[calc(var(--u)*24)] px-[calc(var(--u)*32)] py-[calc(var(--u)*16)]"
              // Opens at its end and follows it; further up, what is read stays where it is. A short chat stands at the foot.
              initialScrollAtEnd={savedPlace === undefined}
              maintainVisibleContentPosition={{ autoscrollToBottomThreshold: AT_END }}
              alignment="bottom"
              onScroll={(event) => {
                scrollOffset.set(event.offset.y);
                jump.scrolled(event);
                props.inChain?.onScroll?.(event.offset.y);
              }}
              onContentSizeChange={({ size }) => jump.placed({ content: size.height })}
              onLayout={({ bounds }) => jump.placed({ viewport: bounds.size.height })}
              each={ordered()}
              keyExtractor={(item) => item.key}
              header={props.inChain !== undefined ? props.inChain.header() : props.bare === true ? undefined : header()}
            >
              {(item, index) => {
                // A cell is reused for another row (or the reply's row after its place moved): then it is made again.
                const cell = computed(() => {
                  const current = item();
                  return current.kind === "output" ? `output:${current.index}` : current.key;
                });
                return (
                  <View class="w-full">
                    {() => {
                      cell();
                      return untracked(() => {
                        const first = item();
                        return first.kind === "output" ? outputRow(item, first, index) : staticRow(item, index);
                      });
                    }}
                  </View>
                );
              }}
            </List>
            <JumpButton targets={() => [{ jump, toEnd: () => listRef?.scrollToEnd({ animated: false }) }]} field={fieldBelow} />
            </View>
          );
        }}
      </View>
      {() => {
        const now = foot();
        const failed = failure();
        if (failed !== undefined && props.inChain?.body !== undefined) {
          return (
            <View class={`w-full self-center px-[calc(var(--u)*32)] pt-[calc(var(--u)*8)] ${columnClass}`}>
              <LoadFailed testID="chat-error" retryTestID="retry-chat" text={failed} onRetry={loadChat} />
            </View>
          );
        }
        if (now === undefined || failed !== undefined) return null;
        // The chain's message field stands under the chat of its link; a question open there takes its place.
        if (props.inChain !== undefined && now.kind !== "question") return null;
        if (innerAsking() && now.kind !== "question") return null;
        builds.foot += 1;
        if (now.kind === "question") {
          return (
            <View testID="question-dock" class="shrink-0 px-[calc(var(--u)*32)] pt-[calc(var(--u)*8)] pb-[calc(var(--u)*20)]">
              <View class={`w-full self-center gap-[calc(var(--u)*8)] ${columnClass}`}>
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
                      if (now.hasTask) status.set(WORDS.sentGoesOn(now.agent ?? WORDS.agent));
                    }}
                  />
                ))}
              </View>
            </View>
          );
        }
        if (now.bot) {
          return (
            <BotField
              client={client}
              chat={chat}
              {...(now.agent === undefined ? {} : { agent: now.agent })}
              {...(now.botName === undefined ? {} : { name: now.botName })}
              {...(now.model === undefined ? {} : { model: now.model })}
              {...(now.context === undefined ? {} : { context: now.context })}
              running={running}
              onCompositionChange={(state) => composing.set(state)}
              onSend={() => void sendBot()}
              onStop={() => void stopReply()}
              refusal={refusal}
              columnClass={columnClass}
              settings={() => view()?.settings}
              onChoose={choose}
              onNewChat={newChat}
              onReview={review}
              waiting={() => view()?.waiting}
              waitingActions={waitingActions}
              onManage={(part) => {
                const open = view();
                if (open === undefined) return;
                const bot = open.owner;
                // The app puts the bot's own chat in the route, which its Back goes to.
                props.go({ page: "botsettings", bot, name: ownerLabel({ type: "bot", id: bot }), chat, section: part });
              }}
            />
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
            quietSend={now.hasTask && controls.hasPrimaryAction()}
            columnClass={columnClass}
          />
        );
      }}
    </View>
  );
}
