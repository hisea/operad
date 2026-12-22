// The chat's rows on the phone (boards Task, TaskSteps, TaskPending): the
// person's message on `fill`, an agent's words in the reading face under its
// mark and name, its steps folded into one line ("9 steps · 1 failed") that
// opens to their list, a refused call with its reason, and the working line.
// What a row shows is the desktop's logic as it is (chatpage.ts, transcript.ts,
// working.ts); only the drawing is the phone's, in the sizes 12, 14, 16.
import { cleanup, Clipboard, computed, Image, openUrl, signal, Text, token, untracked, View } from "nsh";
import { Button as BaseButton, TextView } from "nsh/base";
import type { TextViewCodeBlock } from "nsh/base";
import type { JSX } from "nsh/types";
import type { Message, Owner, Report, TaskDetail, TaskSummary } from "../../desktop/src/api/operad-api";
import { AgentCircle } from "../../desktop/app/agentmark";
import { foldLongText, formatMessageTime, isFindings, parseFindings, replyStats, senderLabel, speakerKindOf, splitMessageBrief, type TaskFinding } from "../../desktop/src/logic/chatpage";
import type { ChatView } from "../../desktop/src/logic/chatstate";
import { iconSource } from "../../desktop/src/logic/icons";
import { httpsLink } from "../../desktop/src/logic/links";
import { barPulses, workingDotPulses } from "../../desktop/src/logic/steps";
import { messagePieces, runWords, type CallLine, type LiveStep, type Piece, type Run, type RunLine } from "../../desktop/src/logic/transcript";
import { messageLineText, serverLineText } from "../../desktop/src/logic/serverlines";
import { severityWord, WORDS } from "../../desktop/src/logic/words";
import { placeLine, turnLine, workingLine } from "../../desktop/src/logic/working";
import { pulseOpacity } from "../../desktop/app/pulse";
import { codeStyle, headingStyle, readStyle } from "../../desktop/app/typeface";
import { chippedDocument, chipRenderer, type ChipEnv } from "../../desktop/app/taskchip";
import { RoundButton } from "./ui";

/** Which briefs, long messages, runs, call groups and thoughts are open. */
export interface Folds {
  readonly open: (key: string) => boolean;
  readonly toggle: (key: string) => void;
}

const READ = "font-(family-name:--font-read) text-base leading-6 text-ink";

/** A code block as TextView draws it, highlighted by its language: 12px mono, scrolling sideways. */
function Code(props: { readonly block: TextViewCodeBlock }) {
  return (
    <View testID="code-block" class="rounded-(--radius-12) bg-fill px-[14px] py-3">
      <TextView
        document={{ blocks: [{ type: "codeBlock", ...props.block }] }}
        classes={{ codeBlock: "font-mono text-xs leading-[18px] text-ink" }}
        styles={{ codeBlock: codeStyle() }}
      />
    </View>
  );
}

/** A review's findings in a message, severity first; never the raw JSON. */
export function Findings(props: { readonly findings: readonly TaskFinding[]; readonly env?: ChipEnv }) {
  const chips = props.env === undefined ? {} : { env: props.env };
  if (props.findings.length === 0) return <Text class="text-sm text-weak">{WORDS.noFindings}</Text>;
  return (
    <View testID="findings-list" class="w-full">
      {props.findings.map((finding, index) => (
        <View testID={`finding:${index}`} class={`flex-row gap-3 py-[10px] ${index > 0 ? "border-t border-ink/9" : ""}`}>
          <Text class={`w-[52px] shrink-0 text-sm leading-[22px] font-medium ${finding.severity === "critical" || finding.severity === "major" ? "text-err" : "text-weak"}`}>
            {severityWord(finding.severity)}
          </Text>
          <View class="min-w-0 flex-1">
            <Markdown text={finding.summary} rootClass="text-base leading-[22px] text-ink" {...chips} />
            {finding.fix === "" ? null : (
              <View class="mt-[2px]">
                <Markdown text={finding.fix} quiet {...chips} />
              </View>
            )}
            <Text style={codeStyle()} class="mt-1 font-mono text-xs leading-[17px] text-weak">{`${finding.file}:${finding.line}`}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}

/** Markdown as the chat shows it: headings, lists, code and links (an https link opens in the browser, nothing else does). */
export function Markdown(props: { readonly text: string; readonly streaming?: boolean; readonly quiet?: boolean; readonly env?: ChipEnv; readonly rootClass?: string }) {
  const root = props.rootClass ?? (props.quiet === true ? "text-sm leading-5 text-mid" : READ);
  // The ids of tasks the app holds are chips in the text, as on the desktop.
  const chipped = chippedDocument(() => props.text, props.streaming === true, props.env);
  return (
    <TextView
      markdown={chipped() === undefined ? props.text : undefined}
      document={chipped()}
      renderCustom={chipRenderer(props.env)}
      options={{ streaming: props.streaming === true }}
      links="report"
      onLinkPress={({ url }) => {
        const https = httpsLink(url);
        if (https !== undefined) void openUrl(https);
      }}
      // A held finger selects text before a chip in it hears the hold (seen on the simulator), so a text with a chip is
      // not selectable: the long press there is the chip's, which copies the id.
      selectable={chipped() === undefined}
      classes={{
        root,
        paragraph: root,
        heading: "font-(family-name:--font-read) font-semibold text-ink",
        code: "font-mono text-xs",
      }}
      styles={props.quiet === true || props.rootClass !== undefined ? { code: codeStyle() } : { root: readStyle(), paragraph: readStyle(), heading: headingStyle(), code: codeStyle() }}
      renderCodeBlock={(block) => {
        if (props.streaming !== true && isFindings(block)) {
          const parsed = parseFindings(block.code);
          if (parsed !== undefined) return <Findings findings={parsed} {...(props.env === undefined ? {} : { env: props.env })} />;
        }
        return <Code block={block} />;
      }}
    />
  );
}

/** The line above a reply: the agent's mark, in a bot's chat the bot's name, and its time. */
function AgentWho(props: { readonly id?: string; readonly agent: string; readonly botName?: string; readonly time?: number }) {
  return (
    <View {...(props.id === undefined ? {} : { testID: `who:${props.id}` })} class="flex-row items-center gap-2">
      <AgentCircle {...(props.id === undefined ? {} : { testID: `mark:${props.id}` })} agent={props.agent} decorative={props.botName !== undefined} />
      {props.botName === undefined ? null : <Text class="min-w-0 shrink text-sm leading-[22px] font-semibold text-ink line-clamp-1">{props.botName}</Text>}
      {props.time === undefined ? null : <Text class="text-sm leading-[22px] tabular-nums text-weak">{formatMessageTime(props.time)}</Text>}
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
          <View testID={props.testID} class="flex-row items-baseline gap-[10px] py-1">
            <Text class="w-[100px] shrink-0 text-sm leading-[22px] text-weak line-clamp-1">{call.name}</Text>
            <Text style={codeStyle()} class={`min-w-0 flex-1 font-mono text-xs leading-[22px] line-clamp-1 ${call.failed ? "text-ink" : "text-mid"}`}>{call.summary}</Text>
            {call.failed ? <Text class="shrink-0 text-sm leading-[22px] text-err">{WORDS.failed}</Text> : null}
          </View>
        );
      }}
      {() => {
        const call = props.call();
        return call.failed && call.error !== "" ? (
          <Text style={codeStyle()} testID={`${props.testID}:why`} class="mb-1 ml-[110px] font-mono text-xs leading-[17px] text-err">
            {call.error}
          </Text>
        ) : null;
      }}
    </View>
  );
}

/** Whether a block is open, as a value that changes only when this block's own state does. */
function opened(folds: Folds, key: string): () => boolean {
  return computed(() => folds.open(key));
}

/** Calls of one tool in a row: one line with its first summary and "×N"; a press opens each call. */
function CallsRow(props: { readonly rowIndex: number; readonly ordinal: number; readonly line: () => Extract<RunLine, { readonly kind: "calls" }>; readonly folds: Folds }) {
  const lineKey = untracked(props.line).key;
  const groupKey = `calls:${props.rowIndex}:${props.ordinal}:${lineKey}`;
  const isOpen = opened(props.folds, groupKey);
  return (
    <View class="flex-col">
      <BaseButton
        testID={groupKey}
        expanded={isOpen()}
        hitSlop={{ top: 8, bottom: 8, left: 0, right: 0 }}
        onPress={() => props.folds.toggle(groupKey)}
        class="w-full flex-row items-baseline gap-[10px] py-1 focus-visible:ring-2 focus-visible:ring-now"
      >
        {() => <Text class="w-[100px] shrink-0 text-left text-sm leading-[22px] text-weak line-clamp-1">{props.line().name}</Text>}
        {() => <Text style={codeStyle()} class="min-w-0 flex-1 text-left font-mono text-xs leading-[22px] text-mid line-clamp-1">{props.line().summary}</Text>}
        {() => <Text class="shrink-0 text-sm leading-[22px] tabular-nums text-weak">{`×${props.line().count}`}</Text>}
      </BaseButton>
      {() =>
        isOpen() ? (
          <View testID={`${groupKey}:open`} class="flex-col">
            <Each of={props.line().calls} key={(call) => call.key}>
              {(call) => <CallRow call={call} testID={`call:${props.rowIndex}:${props.ordinal}:${lineKey}:${untracked(call).key}`} />}
            </Each>
          </View>
        ) : null
      }
    </View>
  );
}

/** One thought in an opened run: Thinking, then its text three lines tall until pressed. */
function ThinkingRow(props: { readonly rowIndex: number; readonly ordinal: number; readonly line: () => Extract<RunLine, { readonly kind: "thinking" }>; readonly folds: Folds }) {
  const thoughtKey = `thought:${props.rowIndex}:${props.ordinal}:${untracked(props.line).key}`;
  const isOpen = opened(props.folds, thoughtKey);
  return (
    <BaseButton
      testID={thoughtKey}
      expanded={isOpen()}
      onPress={() => props.folds.toggle(thoughtKey)}
      class="w-full flex-col items-stretch gap-0 py-1 focus-visible:ring-2 focus-visible:ring-now"
    >
      <Text class="text-left text-sm leading-[22px] text-weak">{WORDS.thinking}</Text>
      {() => <Text style={readStyle()} class={`text-left font-(family-name:--font-read) text-base leading-[22px] text-mid ${isOpen() ? "" : "line-clamp-3"}`}>{props.line().text}</Text>}
    </BaseButton>
  );
}

/** One line of an opened run: its kind is part of its key, so it never changes while the line is there. */
function RunListRow(props: { readonly rowIndex: number; readonly ordinal: number; readonly line: () => RunLine; readonly folds: Folds }) {
  const first = untracked(props.line);
  if (first.kind === "thinking") {
    const thought = (): Extract<RunLine, { readonly kind: "thinking" }> => {
      const now = props.line();
      return now.kind === "thinking" ? now : first;
    };
    return <ThinkingRow rowIndex={props.rowIndex} ordinal={props.ordinal} line={thought} folds={props.folds} />;
  }
  if (first.kind === "calls") {
    const group = (): Extract<RunLine, { readonly kind: "calls" }> => {
      const now = props.line();
      return now.kind === "calls" ? now : first;
    };
    return <CallsRow rowIndex={props.rowIndex} ordinal={props.ordinal} line={group} folds={props.folds} />;
  }
  const call = (): CallLine => {
    const now = props.line();
    return now.kind === "call" ? now : first;
  };
  return <CallRow call={call} testID={`call:${props.rowIndex}:${props.ordinal}:${first.key}`} />;
}

/** A refused call, shown with its reason whether its run is folded or not. */
function RefusedBlock(props: { readonly rowIndex: number; readonly ordinal: number; readonly refusal: () => Run["refusals"][number] }) {
  const key = untracked(props.refusal).key;
  return (
    <View role="status" testID={`refused:${props.rowIndex}:${props.ordinal}:${key}`} class="flex-row gap-[10px] rounded-(--radius-16) border border-edge px-[14px] py-[10px]">
      <View class="mt-[7px] size-[6px] shrink-0 rounded-full bg-err" />
      {() => {
        const refusal = props.refusal();
        return (
          <View class="min-w-0 flex-1">
            <View class="flex-row items-baseline gap-[10px]">
              <Text class="shrink-0 text-sm leading-5 font-semibold text-err">{WORDS.refused}</Text>
              <Text class="shrink-0 text-sm leading-5 text-weak">{refusal.name}</Text>
              <Text style={codeStyle()} class="min-w-0 flex-1 font-mono text-xs leading-5 text-ink line-clamp-1">{refusal.summary}</Text>
            </View>
            <Text class="mt-[2px] text-base leading-[22px] text-ink">{refusal.reason}</Text>
          </View>
        );
      }}
    </View>
  );
}

/** A run of steps between two pieces of the agent's words: one folded line (44 tall) that opens to the list of its steps. */
function RunBlock(props: {
  readonly rowIndex: number;
  readonly ordinal: number;
  readonly run: () => Run;
  readonly folds: Folds;
  readonly onFold?: () => void;
}) {
  const runKey = `run:${props.rowIndex}:${props.ordinal}`;
  const isOpen = opened(props.folds, runKey);
  const words = computed(() => runWords(props.run()), {
    equals: (a, b) => a.count === b.count && a.problems.join("|") === b.problems.join("|"),
  });
  return (
    <View class="w-full gap-2">
      <BaseButton
        testID={runKey}
        expanded={isOpen()}
        onPress={() => {
          const wasOpen = isOpen();
          props.folds.toggle(runKey);
          if (wasOpen) props.onFold?.();
        }}
        class="-my-[10px] -ml-2 h-11 flex-row items-center gap-[6px] self-start rounded-(--radius-8) pr-[10px] pl-[6px] focus-visible:ring-2 focus-visible:ring-now"
      >
        {() => <Image src={iconSource(isOpen() ? "down" : "right", token("weak"))} testID={`${runKey}:chevron`} class="size-[14px] shrink-0" />}
        {() => <Text class="text-base leading-5 tabular-nums text-mid">{words().count}</Text>}
        {() =>
          words().problems.map((problem) => (
            <View class="flex-row items-center gap-[6px]">
              <Text class="text-base leading-5 text-weak">·</Text>
              <Text class="text-base leading-5 tabular-nums text-err">{problem}</Text>
            </View>
          ))
        }
      </BaseButton>
      <Each of={props.run().refusals} key={(refusal) => refusal.key}>
        {(refusal) => <RefusedBlock rowIndex={props.rowIndex} ordinal={props.ordinal} refusal={refusal} />}
      </Each>
      {() =>
        isOpen() ? (
          <View testID={`${runKey}:list`} class="-ml-px flex-col border-l border-edge py-1 pl-3">
            <Each of={props.run().lines} key={(line) => `${line.kind}:${line.key}`}>
              {(line) => <RunListRow rowIndex={props.rowIndex} ordinal={props.ordinal} line={line} folds={props.folds} />}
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
function Pieces(props: { readonly rowIndex: number; readonly pieces: () => readonly Piece[]; readonly streaming?: boolean; readonly folds: Folds; readonly onFold?: () => void; readonly env?: ChipEnv }) {
  return (
    <View class="w-full gap-[10px]">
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
          return <RunBlock rowIndex={props.rowIndex} ordinal={first.ordinal} run={run} folds={props.folds} {...(props.onFold === undefined ? {} : { onFold: props.onFold })} />;
        }}
      </Each>
    </View>
  );
}

/** The line under an agent's reply: Copy at the left, its time and tokens at the right end when known. */
function ReplyLine(props: { readonly message: Message }) {
  const stats = replyStats(props.message);
  return (
    <View testID={`reply-line:${props.message.id}`} class="-mt-2 -ml-3 flex-row items-center">
      <RoundButton
        icon="copy"
        label={WORDS.copy}
        testID={`copy:${props.message.id}`}
        color={token("weak")}
        onPress={() => {
          void Clipboard.writeText(props.message.text);
        }}
      />
      <View class="flex-1" />
      {stats === undefined ? null : (
        <Text testID={`stat:${props.message.id}`} class="text-sm tabular-nums text-weak">
          {stats}
        </Text>
      )}
    </View>
  );
}

/** What a row needs of the chat besides its own message: little, and it changes rarely. */
export interface RowContext {
  readonly isTask: boolean;
  readonly owner: string;
  readonly agent?: string;
  /** A bot's chat: the bot's name, shown beside its agent's mark. */
  readonly botName?: string;
  /** The task's owner, when the chat is a task's. */
  readonly taskOwner?: string;
  /** How the page names that owner. */
  readonly ownerName?: string;
}

export const sameContext = (a: RowContext | undefined, b: RowContext | undefined): boolean =>
  a === b ||
  (a !== undefined && b !== undefined && a.isTask === b.isTask && a.owner === b.owner && a.agent === b.agent && a.botName === b.botName && a.taskOwner === b.taskOwner && a.ownerName === b.ownerName);

const labelView = (context: RowContext): Parameters<typeof senderLabel>[1] => ({
  owner: context.owner,
  ...(context.agent === undefined ? {} : { agent: context.agent }),
  ...(context.taskOwner === undefined ? {} : { task: { owner: { id: context.taskOwner } } }),
});

/** The folded Brief line (the brief embedded in the first task message and the text the server added), opened by a press. */
function BriefFold(props: { readonly id: string; readonly added: string; readonly file?: string; readonly folds: Folds; readonly env?: ChipEnv }) {
  const key = `brief:${props.id}`;
  return (
    <View class="gap-2">
      <BaseButton
        testID={key}
        expanded={props.folds.open(key)}
        onPress={() => props.folds.toggle(key)}
        class="-ml-2 h-11 flex-row items-center gap-2 self-start rounded-(--radius-8) px-2 focus-visible:ring-2 focus-visible:ring-now"
      >
        <Text class="text-base font-medium text-mid">{WORDS.brief}</Text>
        {props.file === undefined || props.file === "" ? null : <Text style={codeStyle()} class="font-mono text-xs text-weak">{props.file}</Text>}
      </BaseButton>
      {() =>
        props.folds.open(key) ? (
          <View testID={`brief-body:${props.id}`} class="pl-2">
            <Markdown text={props.added} quiet {...(props.env === undefined ? {} : { env: props.env })} />
          </View>
        ) : null
      }
    </View>
  );
}

/** A text on `fill`, under its name and time when it has them; a long one is folded. */
function Bubble(props: {
  readonly id: string;
  readonly label?: string;
  readonly time?: number;
  readonly text: string;
  readonly quiet?: boolean;
  readonly folds: Folds;
  readonly env?: ChipEnv;
  /** The names of the files sent with it. */
  readonly files?: readonly string[];
}) {
  const fold = foldLongText(props.text);
  const foldKey = `fold:${props.id}`;
  const time = props.time === undefined ? undefined : formatMessageTime(props.time);
  const chips = props.env === undefined ? {} : { env: props.env };
  return (
    <View testID={`message:${props.id}`} class="w-full gap-[6px]">
      {time === undefined ? null : (
        <View class="flex-row items-center gap-2">
          {props.label === undefined || props.label === "" ? null : <Text class="text-sm leading-[22px] font-semibold text-ink">{props.label}</Text>}
          <Text class="text-sm leading-[22px] tabular-nums text-weak">{time}</Text>
        </View>
      )}
      <View testID={`bubble:${props.id}`} class="w-full gap-[6px] rounded-(--radius-16) bg-fill px-4 py-3">
        {() => <Markdown text={fold.foldable && !props.folds.open(foldKey) ? fold.preview : props.text} quiet={props.quiet === true} {...chips} />}
        {(props.files ?? []).map((name) => <Text class="text-xs text-weak">{name}</Text>)}
        {fold.foldable ? (
          <BaseButton
            testID={foldKey}
            expanded={props.folds.open(foldKey)}
            accessibilityLabel={time === undefined ? "…" : WORDS.joined([props.label ?? "", time])}
            onPress={() => props.folds.toggle(foldKey)}
            class="-mb-2 h-11 items-start justify-center self-start focus-visible:ring-2 focus-visible:ring-now"
          >
            <Image src={iconSource(props.folds.open(foldKey) ? "right" : "down", token("weak"))} class="size-5" />
          </BaseButton>
        ) : null}
      </View>
    </View>
  );
}

/** What a task's agent reported; a silent report, which told nobody, is in the quieter type. */
export function ReportRow(props: { readonly id: string; readonly report: Report; readonly folds: Folds; readonly env?: ChipEnv }) {
  return (
    <Bubble id={props.id} label={WORDS.report} time={props.report.time} text={props.report.text} quiet={props.report.silent} folds={props.folds} {...(props.env === undefined ? {} : { env: props.env })} />
  );
}

/** A task's result, where the chat does not say it already. No heading: the app has no approved word for it. */
export function ResultRow(props: { readonly text: string; readonly folds: Folds; readonly env?: ChipEnv }) {
  return <Bubble id="result" text={props.text} folds={props.folds} {...(props.env === undefined ? {} : { env: props.env })} />;
}

/** One message in the transcript: the person's on `fill` at the right, a session's or the server's under its name on `fill`, an agent's unboxed. */
export function MessageRow(props: {
  readonly message: Message;
  readonly view: RowContext;
  readonly index: number;
  readonly continued: boolean;
  readonly first: boolean;
  readonly ownerName?: string;
  readonly detail?: Pick<TaskDetail, "brief" | "instructions">;
  readonly folds: Folds;
  readonly onFold?: () => void;
  readonly env?: ChipEnv;
}) {
  const { message } = props;
  const chips = props.env === undefined ? {} : { env: props.env };
  const kind = speakerKindOf(message);
  if (kind === "note") return <Text class="text-sm text-weak">{messageLineText(message)}</Text>;

  const split = splitMessageBrief(kind === "server" && message.line !== undefined ? { ...message, text: serverLineText(message.line) } : message, { isFirst: props.first, isTask: props.view.isTask, ...(props.detail === undefined ? {} : { detail: props.detail }) });
  const brief =
    split.brief === undefined ? null : <BriefFold id={message.id} added={split.brief} folds={props.folds} {...chips} {...(split.briefFile === undefined ? {} : { file: split.briefFile })} />;
  const attachments = message.attachments.map((attachment) => <Text class="text-xs text-weak">{attachment.name}</Text>);

  if (kind === "person") {
    return (
      <View class="w-full gap-3">
        {brief}
        <View testID={`message:${message.id}`} class="max-w-[300px] gap-[6px] self-end rounded-(--radius-16) bg-fill px-4 py-[10px]">
          <Markdown text={split.text} {...chips} />
          {attachments}
        </View>
      </View>
    );
  }

  if (kind === "session" || kind === "server") {
    const label = senderLabel(message, labelView(props.view), props.ownerName) ?? "";
    return (
      <View class="w-full gap-3">
        {brief}
        <Bubble id={message.id} label={label} time={message.time} text={split.text} files={message.attachments.map((attachment) => attachment.name)} folds={props.folds} {...chips} />
      </View>
    );
  }

  const pieces = messagePieces(message);
  return (
    <View testID={`message:${message.id}`} class="w-full gap-[10px]">
      {props.continued ? null : <AgentWho id={message.id} agent={props.view.agent ?? WORDS.agent} {...(props.view.botName === undefined ? {} : { botName: props.view.botName })} time={message.time} />}
      <Pieces rowIndex={props.index} pieces={() => pieces} folds={props.folds} {...chips} {...(props.onFold === undefined ? {} : { onFold: props.onFold })} />
      {attachments}
      <ReplyLine message={message} />
    </View>
  );
}

/** The reply being written: its pieces follow it as it grows. */
export function OutputRow(props: { readonly context: () => RowContext | undefined; readonly pieces: () => readonly Piece[]; readonly index: number; readonly folds: Folds; readonly onFold?: () => void; readonly env?: ChipEnv }) {
  return (
    <View testID="output" class="w-full gap-[10px]">
      {() => {
        const context = props.context();
        return <AgentWho agent={context?.agent ?? WORDS.agent} {...(context?.botName === undefined ? {} : { botName: context.botName })} />;
      }}
      <Pieces rowIndex={props.index} pieces={props.pieces} streaming folds={props.folds} {...(props.env === undefined ? {} : { env: props.env })} {...(props.onFold === undefined ? {} : { onFold: props.onFold })} />
    </View>
  );
}

/** A question that ended, in place: its text and what was answered. */
export function EndedRow(props: { readonly id: string; readonly text: string; readonly line: string }) {
  return (
    <View testID={`ended:${props.id}`} class="w-full gap-1 py-1">
      <Text class="text-sm leading-5 text-mid">{props.text}</Text>
      <Text class="text-base leading-6 font-semibold text-ink">{props.line}</Text>
    </View>
  );
}

/** What the working line reads of the chat: only its own changes redraw it. */
export interface WorkingSource {
  /** A running task, or none: then a turn that began at `turnStartedAt` on the app's clock. */
  readonly task?: TaskSummary;
  readonly turnStartedAt?: number;
  /** The round waits for a place: the line says so, without a time. */
  readonly waits?: true;
  readonly steps: readonly LiveStep[];
  readonly output: string;
  readonly detail?: Pick<TaskDetail, "links">;
  readonly asking: boolean;
}

/**
 * The working line of an opened running task: a pulsing `step` dot, the action
 * in `mid`, its object in code in `weak`, and the current step's time, after
 * the last message. Hidden while words arrive (the caret stands for it) and
 * when the task is not working. Its own clock keeps its changes from redrawing
 * the list or the rows.
 */
export function WorkingLineView(props: { readonly source: () => WorkingSource | undefined }) {
  const tick = signal(Date.now());
  const timer = setInterval(() => tick.set(Date.now()), 1000);
  cleanup(() => clearInterval(timer));
  const pulse = pulseOpacity(() => workingDotPulses(props.source()));
  const current = () => {
    const now = props.source();
    if (now === undefined || now.output !== "") return undefined;
    if (now.waits === true && (now.task === undefined || now.task.state === "working")) return placeLine();
    if (now.task === undefined) {
      return now.turnStartedAt === undefined ? undefined : turnLine({ steps: now.steps, output: now.output, startedAt: now.turnStartedAt, now: tick() });
    }
    if (now.task.state !== "working") return undefined;
    return workingLine({
      task: now.task,
      steps: now.steps,
      output: now.output,
      ...(now.detail === undefined ? {} : { detail: now.detail }),
      now: tick(),
    });
  };
  return (
    <View testID="working-line-wrap" class="w-full">
      {() => {
        const line = current();
        if (line === undefined) return null;
        return (
          <View testID="working-line" role="status" accessible accessibilityLabel={line.announce} class="min-h-[22px] flex-row items-center gap-2">
            <View testID="working-dot" style={{ opacity: pulse }} class="mx-px size-[6px] shrink-0 rounded-[3px] bg-step" />
            <Text testID="working-word" class="shrink-0 text-sm text-mid">
              {line.word}
            </Text>
            {line.object === undefined ? null : (
              <Text testID="working-object" style={codeStyle()} class="min-w-0 shrink font-mono text-xs text-weak line-clamp-1">
                {line.object}
              </Text>
            )}
            {line.time === undefined ? null : (
              <Text testID="working-time" class="shrink-0 text-sm tabular-nums text-weak">
                {line.time}
              </Text>
            )}
          </View>
        );
      }}
    </View>
  );
}

/** What a row needs of the chat: who its sessions are and how the page names the owner. */
export function rowContextOf(view: ChatView, ownerName: (owner: Owner) => string): RowContext {
  return {
    isTask: view.kind === "task" || view.task !== undefined,
    owner: view.owner,
    ...(view.agent === undefined ? {} : { agent: view.agent }),
    // A bot's chat is the bot's: its replies carry the bot's name, which follows a rename.
    ...(view.kind === "bot" ? { botName: ownerName({ type: "bot", id: view.owner }), ownerName: ownerName({ type: "bot", id: view.owner }) } : {}),
    ...(view.task === undefined ? {} : { taskOwner: view.task.owner.id, ownerName: ownerName(view.task.owner) }),
  };
}
