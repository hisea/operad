// The card of /queues, /today, /doctor and /usage (boards CommandCard, CommandQueues, CommandToday, CommandDoctor,
// CommandUsage and their dark ones): the last thing in the chat, above the message field. It scrolls with the chat and has no scroll of its
// own. What it says is worked out by ../src/logic/commandcard.ts; this draws it.
import { computed, signal, token, Text, View, type Signal } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { JSX } from "nsh/types";
import { AgentIcon } from "./agentmark";
import {
  cardChangeIn,
  doctorView,
  elapsedText,
  heldAfter,
  queuesView,
  todayView,
  type CardScope,
  type CardState,
  type CommandCards,
  type DoctorView,
  type HeldHeight,
  type QueueBlock,
  type QueueRow,
  type QueuesView,
  type TodayGroup,
  type TodayRow,
  type TodaySection,
} from "../src/logic/commandcard";
import { lineParts } from "../src/logic/taskid";
import { usageView, type UsageView } from "../src/logic/usage";
import { WORDS } from "../src/logic/words";
import { liveClock } from "./liveclock";
import { FILL, type jumpPresence } from "./motion";
import { shadow } from "./raised";
import { TaskId } from "./taskid";
import { codeStyle } from "./typeface";
import { Icon, IconButton, LoadFailed, StateMark, Weak } from "./ui";
import { UsageCard } from "./usagecard";

type Body =
  | { readonly name: "/queues"; readonly view: QueuesView; readonly opening: number }
  | { readonly name: "/today"; readonly view: readonly TodayGroup[] }
  | { readonly name: "/doctor"; readonly view: DoctorView }
  | { readonly name: "/usage"; readonly view: UsageView };

function bodyOf(state: CardState, scope: CardScope, opened: ReadonlySet<string>, now: number): Body | undefined {
  const data = state.data;
  if (data === undefined) return undefined;
  if (data.name === "/queues") return { name: data.name, view: queuesView(data.answer, data.usage, scope, opened, now, data.plansRead), opening: data.opening };
  if (data.name === "/today") return { name: data.name, view: todayView(data.answer, scope) };
  if (data.name === "/usage") return { name: data.name, view: usageView(data.usage, now) };
  return { name: data.name, view: doctorView(data.answer, now) };
}

const RULE = "border-t border-ink/9";

/** A line of text with the ids in it as pills, as wide as what it says. */
function Status(props: { readonly line: string; readonly slot: string }) {
  return (
    <View class="min-w-0 shrink flex-row items-center justify-end">
      {lineParts(props.line).map((part, at) =>
        "id" in part ? <TaskId id={part.id} line inRow slot={`${props.slot}#${at}`} /> : <Text class="min-w-0 shrink text-xs text-weak line-clamp-1">{part.text}</Text>,
      )}
    </View>
  );
}

/** One line of a task: it opens the task. */
function TaskLine(props: { readonly testID: string; readonly onOpen: () => void; readonly mark: CardMark; readonly task: string; readonly title: string; readonly own?: string; readonly commands?: readonly string[]; readonly children?: JSX.Element }) {
  return (
    <BaseButton
      testID={props.testID}
      role="link"
      onPress={props.onOpen}
      style={FILL}
      class="mx-[calc(var(--u)*-8)] min-h-8 flex-row items-center gap-[calc(var(--u)*10)] rounded-(--radius-8) px-[calc(var(--u)*8)] hover:bg-fill focus-visible:ring-2 focus-visible:ring-now"
    >
      <View role="image" accessible accessibilityLabel={props.mark.label} class="w-4 shrink-0">
        <StateMark icon={props.mark.icon} />
      </View>
      <View class="min-w-[calc(var(--u)*92)] shrink-0 flex-row">
        <TaskId id={props.task} line inRow slot={props.testID} />
      </View>
      <View class="min-w-0 flex-1">
        <View class="min-w-0 flex-row items-baseline gap-[calc(var(--u)*10)]">
          <Text class="min-w-0 shrink text-(length:--fs-ui-13) leading-[18px] text-ink line-clamp-1">{props.title}</Text>
          {props.own === undefined ? null : <Text class="shrink-0 text-xs text-weak">{props.own}</Text>}
        </View>
        {(props.commands ?? []).map((command) => (
          <Text style={codeStyle()} class="font-mono text-(length:--fs-code-12) text-weak line-clamp-1">
            {command}
          </Text>
        ))}
      </View>
      {props.children}
    </BaseButton>
  );
}

type CardMark = { readonly icon: QueueRow["icon"]; readonly label: string };

const Time = (props: { readonly text: string | (() => string) }) => (
  <Text class="w-12 shrink-0 text-right text-xs tabular-nums text-weak">{typeof props.text === "function" ? props.text() : props.text}</Text>
);

function Heading(props: { readonly name: string; readonly first: boolean }) {
  return (
    <View role="header" accessible accessibilityLabel={props.name} class={`h-7 flex-row items-center gap-[calc(var(--u)*8)] ${props.first ? "mt-[calc(var(--u)*4)]" : "mt-[calc(var(--u)*12)]"}`}>
      <Icon name="stack" size={14} color={token("weak")} />
      <Text class="text-(length:--fs-ui-13) leading-[18px] font-semibold text-ink">{props.name}</Text>
    </View>
  );
}

function Places(props: { readonly queue: QueueBlock }) {
  return (
    <View role="image" accessible accessibilityLabel={props.queue.label} testID={`places:${props.queue.key}`} class="flex-row gap-[calc(var(--u)*3)]">
      {Array.from({ length: Math.max(props.queue.places, props.queue.used) }, (_, at) => (
        <View testID={at < props.queue.used ? "place:taken" : "place:free"} class={`size-2 rounded-[2px] ${at < props.queue.used ? "bg-mid" : "border border-ink/38"}`} />
      ))}
    </View>
  );
}

function Queue(props: { readonly queue: QueueBlock; readonly rule: boolean; readonly now: () => number; readonly onOpen: (chat: string) => void; readonly onMore: (queue: string) => void }) {
  const { queue } = props;
  return (
    <View testID={`queue:${queue.key}`} class={`py-[calc(var(--u)*2)] ${props.rule ? RULE : ""}`}>
      <View class="h-8 flex-row items-center gap-[calc(var(--u)*10)]">
        <Text class="min-w-[calc(var(--u)*52)] text-(length:--fs-ui-13) font-semibold text-ink">{queue.name}</Text>
        <Places queue={queue} />
        <Text class="text-xs tabular-nums text-weak">{`${queue.used}/${queue.places}`}</Text>
      </View>
      {queue.node === undefined ? null : (
        // A line of its own under the queue: a long name is cut, the state stays whole.
        <View testID={`node:${queue.key}`} class="mb-1 min-w-0 flex-row items-center gap-[calc(var(--u)*6)]">
          <Icon name="term" size={14} color={token("weak")} />
          <Text testID={`node-name:${queue.key}`} class="min-w-0 shrink text-xs font-medium text-mid line-clamp-1">{queue.node.name}</Text>
          <View class={`size-1.5 shrink-0 rounded-full ${queue.node.online ? "bg-ok" : "border border-weak"}`} />
          <Text testID={`node-state:${queue.key}`} class="shrink-0 text-xs text-weak">{queue.node.line}</Text>
        </View>
      )}
      {queue.rows.map((row) => (
        <TaskLine
          testID={`card-row:${queue.key}:${row.task}`}
          onOpen={() => props.onOpen(row.task)}
          mark={{ icon: row.icon, label: row.iconLabel }}
          task={row.task}
          title={row.title}
          {...(row.own === undefined ? {} : { own: row.own })}
          commands={row.commands}
        >
          <Status line={row.status} slot={`card-status:${queue.key}:${row.task}`} />
          <Time text={() => elapsedText(props.now() - row.since)} />
        </TaskLine>
      ))}
      {queue.more === 0 ? null : (
        <BaseButton
          testID={`more:${queue.key}`}
          accessibilityState={{ expanded: false }}
          onPress={() => props.onMore(queue.key)}
          style={FILL}
          class="h-7 flex-row items-center gap-[calc(var(--u)*6)] self-start rounded-(--radius-8) focus-visible:ring-2 focus-visible:ring-now"
        >
          <Icon name="down" size={12} color={token("mid")} />
          <Text class="text-(length:--fs-ui-13) font-medium text-mid">{WORDS.moreRows(queue.more)}</Text>
        </BaseButton>
      )}
    </View>
  );
}

function Queues(props: { readonly view: QueuesView; readonly now: () => number; readonly onOpen: (chat: string) => void; readonly onMore: (queue: string) => void ; readonly opening: number; readonly held: Signal<HeldHeight>}) {
  // The agents' line is never lower than it was: a place given back must not draw the rows up.
  const least = (): number => (props.held().opening === props.opening ? props.held().height : 0);
  return (
    <View>
      {props.view.agents.length === 0 ? null : (
        <View
          testID="card-agents"
          style={{ minHeight: least() }}
          onLayout={({ bounds }) => props.held.set(heldAfter(props.held(), props.opening, bounds.size.width, bounds.size.height))}
          class="flex-row flex-wrap gap-x-[calc(var(--u)*24)] gap-y-[calc(var(--u)*4)] rounded-(--radius-10) bg-well px-[calc(var(--u)*12)] py-[calc(var(--u)*8)]">
          {props.view.agents.map((agent) => (
            <View testID={`card-agent:${agent.agent}`} class="flex-row items-center gap-[calc(var(--u)*6)]">
              <AgentIcon agent={agent.agent} color={token("ink")} />
              <Text class="text-(length:--fs-ui-13) leading-[18px] font-medium text-ink">{agent.name}</Text>
              <Text class="text-(length:--fs-ui-13) leading-[18px] tabular-nums text-mid">{String(agent.used)}</Text>
              {agent.room === undefined ? (
                agent.left === undefined ? null : <Text class="text-(length:--fs-ui-13) leading-[18px] text-weak">{agent.left}</Text>
              ) : (
                // The number's place is kept before it is read, so that the line does not wrap anew and push the rows down.
                <View>
                  <Text accessibilityElementsHidden class="text-(length:--fs-ui-13) leading-[18px] text-weak opacity-0">
                    {agent.room}
                  </Text>
                  {agent.left === undefined ? null : <Text class="absolute top-0 left-0 text-(length:--fs-ui-13) leading-[18px] text-weak">{agent.left}</Text>}
                </View>
              )}
            </View>
          ))}
        </View>
      )}
      {props.view.groups.length === 0 ? <Weak text={WORDS.empty} /> : null}
      <View class="mt-[calc(var(--u)*4)]">
        {props.view.groups.map((group, index) => (
          <View testID={`card-project:${group.key}`}>
            {group.heading === undefined ? null : <Heading name={group.heading} first={index === 0} />}
            {group.queues.map((queue, at) => (
              <Queue queue={queue} rule={at > 0} now={props.now} onOpen={props.onOpen} onMore={props.onMore} />
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

function TodayLine(props: { readonly section: TodaySection["key"]; readonly row: TodayRow; readonly onOpen: (chat: string) => void }) {
  const { row } = props;
  return (
    <TaskLine testID={`card-row:${row.key}`} onOpen={() => props.onOpen(row.chat)} mark={{ icon: row.icon, label: row.iconLabel }} task={row.task} title={row.title}>
      {row.note === undefined ? null : <Text class="shrink-0 text-right text-xs text-weak">{row.note}</Text>}
      {props.section !== "merged" ? null : <Text class="shrink-0 text-right text-xs tabular-nums text-weak">{row.time ?? ""}</Text>}
      {row.took === undefined ? null : <Time text={row.took} />}
    </TaskLine>
  );
}

function Today(props: { readonly groups: readonly TodayGroup[]; readonly onOpen: (chat: string) => void }) {
  return (
    <View>
      {props.groups.length === 0 ? <Weak text={WORDS.empty} /> : null}
      {props.groups.map((group, index) => (
        <View testID={`card-project:${group.key}`}>
          {group.heading === undefined ? null : <Heading name={group.heading} first={index === 0} />}
          <View class="flex-row flex-wrap gap-x-[calc(var(--u)*24)] gap-y-[calc(var(--u)*4)] rounded-(--radius-10) bg-well px-[calc(var(--u)*12)] py-[calc(var(--u)*8)]">
            {group.counts.map((count) => (
              <View accessible accessibilityLabel={`${count.label} ${count.value}`} class="flex-row gap-[calc(var(--u)*6)]">
                <Text class="text-(length:--fs-ui-13) leading-[18px] text-mid">{count.label}</Text>
                <Text class="text-(length:--fs-ui-13) leading-[18px] font-semibold tabular-nums text-ink">{String(count.value)}</Text>
              </View>
            ))}
          </View>
          <View class="mt-[calc(var(--u)*6)]">
            {group.sections.length === 0 ? <Weak text={WORDS.empty} /> : null}
            {group.sections.map((section, at) => (
              <View testID={`card-section:${section.key}`} class={`py-[calc(var(--u)*2)] ${at > 0 ? RULE : ""}`}>
                <View role="header" accessible accessibilityLabel={`${section.heading} ${section.count}`} class="h-8 flex-row items-center gap-[calc(var(--u)*8)]">
                  <Text class="text-(length:--fs-ui-13) font-semibold text-ink">{section.heading}</Text>
                  <Text class="text-(length:--fs-ui-13) tabular-nums text-weak">{String(section.count)}</Text>
                </View>
                {section.rows.map((row) => (
                  <TodayLine section={section.key} row={row} onOpen={props.onOpen} />
                ))}
              </View>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

const AREA_CLASS = "w-[calc(var(--u)*84)] shrink-0 text-(length:--fs-ui-13) leading-[18px] font-medium text-ink";

function Doctor(props: { readonly view: DoctorView }) {
  return (
    <View>
      {props.view.problems.map((problem, at) => (
        <View testID={`card-problem:${problem.key}`} class={`flex-row items-start gap-[calc(var(--u)*10)] pt-[calc(var(--u)*8)] pb-[calc(var(--u)*10)] ${at > 0 ? RULE : ""}`}>
          <View role="image" accessible accessibilityLabel={WORDS.checkProblem} class="h-[18px] w-4 shrink-0 justify-center">
            <Icon name="state-failed" color={token("err")} mark={token("sheet")} />
          </View>
          <Text class={AREA_CLASS}>{problem.area}</Text>
          <View class="min-w-0 flex-1">
            <Text class="text-(length:--fs-ui-13) leading-[18px] font-medium text-ink">{problem.title}</Text>
            {problem.advice === undefined ? null : <Text class="mt-[calc(var(--u)*2)] text-(length:--fs-ui-13) leading-[18px] text-mid">{problem.advice}</Text>}
          </View>
        </View>
      ))}
      <View class={props.view.problems.length > 0 ? `pt-[calc(var(--u)*4)] ${RULE}` : ""}>
        {props.view.rows.map((row) => (
          <View testID={`card-check:${row.key}`} class="min-h-8 flex-row items-center gap-[calc(var(--u)*10)]">
            <View role="image" accessible accessibilityLabel={WORDS.checkOk} class="w-4 shrink-0">
              <Icon name="check" color={token("ok")} />
            </View>
            <Text class={AREA_CLASS}>{row.name}</Text>
            <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) leading-[18px] text-mid line-clamp-1">{row.value}</Text>
            {row.side === undefined ? null : <Text class="shrink-0 text-xs tabular-nums text-weak">{row.side}</Text>}
          </View>
        ))}
      </View>
    </View>
  );
}

const HEAD_TONE = { plain: "text-mid", low: "font-medium text-warn", limit: "font-medium text-err" } as const;

/**
 * The card of one chat. `presence` is the page's, so that a cell of the list that is made again does not come in again;
 * it keeps what it showed while it goes.
 */
export function CommandCard(props: {
  readonly cards: CommandCards;
  readonly scope: () => CardScope;
  readonly presence: ReturnType<typeof jumpPresence>;
  /** A line of a task was pressed: the task's chat. */
  readonly onOpen: (chat: string) => void;
}) {
  let last: CardState | undefined;
  const held = signal<HeldHeight>({ opening: 0, width: 0, height: 0 });
  const state = computed((): CardState | undefined => {
    const now = props.cards.state();
    if (now !== undefined) last = now;
    return now ?? last;
  });
  const now = liveClock(
    () => cardChangeIn(state(), Date.now()) !== undefined,
    (at) => cardChangeIn(state(), at),
  );
  // A value that changes only when what is written does: a tick, or a read that found nothing new, draws nothing again.
  const body = computed(
    (): Body | undefined => {
      const shown = state();
      return shown === undefined ? undefined : bodyOf(shown, props.scope(), props.cards.opened(), now());
    },
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const name = computed(() => state()?.name ?? "/queues");
  const failure = computed(() => state()?.failure);
  const head = computed((): { readonly text: string; readonly tone: string } | undefined => {
    const shown = body();
    if (shown?.name === "/doctor") return { text: shown.view.head, tone: shown.view.bad ? "font-medium text-err" : "text-mid" };
    if (shown?.name !== "/usage" || shown.view.head === undefined) return undefined;
    return { text: shown.view.head.text, tone: HEAD_TONE[shown.view.head.state] };
  });
  return (
    <View
      testID="command-card"
      role="region"
      accessibilityLabel={name()}
      style={[{ boxShadow: shadow("card") }, props.presence.style()]}
      class="w-full overflow-hidden rounded-(--radius-16) bg-lift"
    >
      <View class="h-11 flex-row items-center gap-[calc(var(--u)*10)] pr-[calc(var(--u)*8)] pl-[calc(var(--u)*16)]">
        <Text style={codeStyle()} class="font-mono text-(length:--fs-code-13) font-medium text-ink">
          {name()}
        </Text>
        {() => {
          const shown = head();
          return shown === undefined ? null : (
            <Text testID="card-head" class={`min-w-0 shrink text-(length:--fs-ui-13) line-clamp-1 ${shown.tone}`}>
              {shown.text}
            </Text>
          );
        }}
        <View class="flex-1" />
        <Text class="shrink-0 text-xs text-weak">{WORDS.onlyYouSeeThis}</Text>
        <IconButton icon="x" label={WORDS.close} testID="card-close" onPress={() => props.cards.close()} />
      </View>
      <View class="px-[calc(var(--u)*16)] pb-[calc(var(--u)*12)]">
        {() => {
          const text = failure();
          return text === undefined ? null : (
            <View class="pb-[calc(var(--u)*8)]">
              <LoadFailed testID="card-failed" retryTestID="card-retry" text={text} onRetry={() => props.cards.retry()} />
            </View>
          );
        }}
        {() => {
          const shown = body();
          if (shown === undefined) return failure() === undefined ? <Weak text="…" /> : null;
          if (shown.name === "/queues") return <Queues view={shown.view} opening={shown.opening} held={held} now={now} onOpen={props.onOpen} onMore={(queue) => props.cards.more(queue)} />;
          if (shown.name === "/today") return <Today groups={shown.view} onOpen={props.onOpen} />;
          if (shown.name === "/usage") return <UsageCard groups={shown.view.groups} />;
          return <Doctor view={shown.view} />;
        }}
      </View>
    </View>
  );
}
