// The card of /queues, /today, /doctor and /usage on the phone (boards PhoneQueues, PhoneToday, PhoneDoctor,
// PhoneUsage and their dark ones): the last thing in the chat, above the message field, with no scroll of its own. A line of a task is two lines
// high and every target at least 44. What it says is worked out by ../../desktop/src/logic/commandcard.ts, as on the
// desktop; this draws it.
import { computed, signal, Text, token, View, type Signal } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { JSX } from "nsh/types";
import { AgentIcon } from "../../desktop/app/agentmark";
import { liveClock } from "../../desktop/app/liveclock";
import type { jumpPresence } from "../../desktop/app/motion";
import { shadow } from "../../desktop/app/raised";
import { TaskId } from "../../desktop/app/taskid";
import { codeStyle } from "../../desktop/app/typeface";
import { Icon, StateMark } from "../../desktop/app/ui";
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
} from "../../desktop/src/logic/commandcard";
import { lineParts } from "../../desktop/src/logic/taskid";
import { usageView, type UsageView } from "../../desktop/src/logic/usage";
import { WORDS } from "../../desktop/src/logic/words";
import { ActionButton, RoundButton } from "./ui";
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
const SECOND = "text-sm leading-5 text-mid";

/** One line of a task: two rows, the whole of it opens the task. */
function TaskLine(props: {
  readonly testID: string;
  readonly onOpen: () => void;
  readonly icon: QueueRow["icon"];
  readonly iconLabel: string;
  readonly task: string;
  readonly title: string;
  /** At the right of the title, such as how long it has run. */
  readonly time?: string | (() => string);
  /** The second row: what it does or waits for; a task id in it is a pill. */
  readonly status?: string;
  readonly own?: string;
  readonly commands?: readonly string[];
}) {
  const time = (): string => (typeof props.time === "function" ? props.time() : (props.time ?? ""));
  return (
    <BaseButton
      testID={props.testID}
      role="link"
      accessibilityLabel={WORDS.joined([props.iconLabel, props.title, props.task, ...[props.status, props.own, ...(props.commands ?? []), time()].filter((part): part is string => part !== undefined && part !== "")])}
      onPress={props.onOpen}
      class={`w-full py-[10px] ${RULE} focus-visible:ring-2 focus-visible:ring-now`}
    >
      <View class="flex-row items-start gap-[10px]">
        <View class="h-[22px] w-4 shrink-0 justify-center">
          <StateMark icon={props.icon} />
        </View>
        <Text class="min-w-0 flex-1 text-base leading-[22px] font-medium text-ink line-clamp-2">{props.title}</Text>
        {props.time === undefined ? null : <Text class="shrink-0 text-xs leading-[22px] tabular-nums text-weak">{time()}</Text>}
      </View>
      <View class="mt-1 flex-row flex-wrap items-center gap-x-2 gap-y-1 pl-[26px]">
        <TaskId id={props.task} inRow slot={props.testID} />
        {props.status === undefined ? null : (
          <View class="min-w-0 shrink flex-row flex-wrap items-center gap-x-[6px] gap-y-1">
            {lineParts(props.status).map((part, at) => ("id" in part ? <TaskId id={part.id} inRow slot={`${props.testID}#${at}`} /> : <Text class={`min-w-0 shrink ${SECOND}`}>{part.text}</Text>))}
          </View>
        )}
        {props.own === undefined ? null : <Text class="text-sm leading-5 text-weak">{props.own}</Text>}
      </View>
      {(props.commands ?? []).map((command) => (
        <Text style={codeStyle()} class="mt-1 pl-[26px] font-mono text-xs leading-5 text-weak line-clamp-1">
          {command}
        </Text>
      ))}
    </BaseButton>
  );
}

function Heading(props: { readonly name: string; readonly first: boolean }) {
  return (
    <View role="header" accessible accessibilityLabel={props.name} class={`h-8 flex-row items-center gap-2 ${props.first ? "mt-[6px]" : "mt-3"}`}>
      <Icon name="stack" size={14} color={token("weak")} />
      <Text class="text-sm leading-5 font-semibold text-ink">{props.name}</Text>
    </View>
  );
}

function Queue(props: { readonly queue: QueueBlock; readonly rule: boolean; readonly now: () => number; readonly onOpen: (chat: string, title: string) => void; readonly onMore: (queue: string) => void }) {
  const { queue } = props;
  return (
    <View testID={`queue:${queue.key}`} class={props.rule ? RULE : ""}>
      <View class="h-10 flex-row items-center gap-[10px]">
        <Text class="min-w-14 text-sm font-semibold text-ink">{queue.name}</Text>
        <View role="image" accessible accessibilityLabel={queue.label} testID={`places:${queue.key}`} class="flex-row gap-[3px]">
          {Array.from({ length: Math.max(queue.places, queue.used) }, (_, at) => (
            <View class={`size-[10px] rounded-[2px] ${at < queue.used ? "bg-mid" : "border border-ink/38"}`} />
          ))}
        </View>
        <Text class="text-sm tabular-nums text-weak">{`${queue.used}/${queue.places}`}</Text>
      </View>
      {queue.node === undefined ? null : (
        // A line of its own under the queue: a long name is cut, the state stays whole.
        <View testID={`node:${queue.key}`} class="-mt-1 mb-2 min-w-0 flex-row items-center gap-[6px]">
          <Icon name="term" size={14} color={token("weak")} />
          <Text testID={`node-name:${queue.key}`} class="min-w-0 shrink text-sm font-medium text-mid line-clamp-1">
            {queue.node.name}
          </Text>
          <View class={`size-1.5 shrink-0 rounded-full ${queue.node.online ? "bg-ok" : "border border-weak"}`} />
          <Text testID={`node-state:${queue.key}`} class="shrink-0 text-sm text-weak">
            {queue.node.line}
          </Text>
        </View>
      )}
      {queue.rows.map((row) => (
        <TaskLine
          testID={`card-row:${queue.key}:${row.task}`}
          onOpen={() => props.onOpen(row.task, row.title)}
          icon={row.icon}
          iconLabel={row.iconLabel}
          task={row.task}
          title={row.title}
          time={() => elapsedText(props.now() - row.since)}
          status={row.status}
          {...(row.own === undefined ? {} : { own: row.own })}
          commands={row.commands}
        />
      ))}
      {queue.more === 0 ? null : (
        <BaseButton
          testID={`more:${queue.key}`}
          accessibilityState={{ expanded: false }}
          onPress={() => props.onMore(queue.key)}
          class={`h-11 w-full flex-row items-center gap-[6px] ${RULE} focus-visible:ring-2 focus-visible:ring-now`}
        >
          <Icon name="down" size={14} color={token("mid")} />
          <Text class="text-sm font-medium text-mid">{WORDS.moreRows(queue.more)}</Text>
        </BaseButton>
      )}
    </View>
  );
}

const WELL = "flex-row flex-wrap gap-x-5 gap-y-1 rounded-(--radius-12) bg-well px-3 py-[10px]";

function Queues(props: { readonly view: QueuesView; readonly now: () => number; readonly onOpen: (chat: string, title: string) => void; readonly onMore: (queue: string) => void ; readonly opening: number; readonly held: Signal<HeldHeight>}) {
  // The agents' line is never lower than it was: a place given back must not draw the rows up.
  const least = (): number => (props.held().opening === props.opening ? props.held().height : 0);
  return (
    <View>
      {props.view.agents.length === 0 ? null : (
        <View
          testID="card-agents"
          style={{ minHeight: least() }}
          onLayout={({ bounds }) => props.held.set(heldAfter(props.held(), props.opening, bounds.size.width, bounds.size.height))}
          class={WELL}>
          {props.view.agents.map((agent) => (
            <View testID={`card-agent:${agent.agent}`} class="flex-row items-center gap-[6px]">
              <AgentIcon agent={agent.agent} color={token("mid")} />
              <Text class="text-sm leading-5 font-medium text-ink">{agent.name}</Text>
              <Text class="text-sm leading-5 tabular-nums text-mid">{String(agent.used)}</Text>
              {agent.room === undefined ? (
                agent.left === undefined ? null : <Text class="text-sm leading-5 tabular-nums text-weak">{agent.left}</Text>
              ) : (
                // The number's place is kept before it is read, so that the line does not wrap anew and push the rows down.
                <View>
                  <Text accessibilityElementsHidden class="text-sm leading-5 tabular-nums text-weak opacity-0">
                    {agent.room}
                  </Text>
                  {agent.left === undefined ? null : <Text class="absolute top-0 left-0 text-sm leading-5 tabular-nums text-weak">{agent.left}</Text>}
                </View>
              )}
            </View>
          ))}
        </View>
      )}
      {props.view.groups.length === 0 ? <Text class={SECOND}>{WORDS.empty}</Text> : null}
      <View class="mt-[6px]">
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

/** A merged task has how long it took beside its title and when it was merged below; the others say their note. */
function TodayLine(props: { readonly section: TodaySection["key"]; readonly row: TodayRow; readonly onOpen: (chat: string, title: string) => void }) {
  const { row } = props;
  const status = props.section === "merged" ? row.time : row.note;
  return (
    <TaskLine
      testID={`card-row:${row.key}`}
      onOpen={() => props.onOpen(row.chat, row.title)}
      icon={row.icon}
      iconLabel={row.iconLabel}
      task={row.task}
      title={row.title}
      {...(row.took === undefined ? {} : { time: row.took })}
      {...(status === undefined ? {} : { status })}
    />
  );
}

function Today(props: { readonly groups: readonly TodayGroup[]; readonly onOpen: (chat: string, title: string) => void }) {
  return (
    <View>
      {props.groups.length === 0 ? <Text class={SECOND}>{WORDS.empty}</Text> : null}
      {props.groups.map((group, index) => (
        <View testID={`card-project:${group.key}`}>
          {group.heading === undefined ? null : <Heading name={group.heading} first={index === 0} />}
          <View class={WELL}>
            {group.counts.map((count) => (
              <View accessible accessibilityLabel={`${count.label} ${count.value}`} class="flex-row gap-[6px]">
                <Text class={SECOND}>{count.label}</Text>
                <Text class="text-sm leading-5 font-semibold tabular-nums text-ink">{String(count.value)}</Text>
              </View>
            ))}
          </View>
          <View class="mt-[6px]">
            {group.sections.length === 0 ? <Text class={`${SECOND} pt-2`}>{WORDS.empty}</Text> : null}
            {group.sections.map((section, at) => (
              <View testID={`card-section:${section.key}`} class={at > 0 ? RULE : ""}>
                <View role="header" accessible accessibilityLabel={`${section.heading} ${section.count}`} class="h-10 flex-row items-center gap-2">
                  <Text class="text-sm font-semibold text-ink">{section.heading}</Text>
                  <Text class="text-sm tabular-nums text-weak">{String(section.count)}</Text>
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

function Doctor(props: { readonly view: DoctorView }) {
  return (
    <View>
      {props.view.problems.map((problem, at) => (
        <View testID={`card-problem:${problem.key}`} class={`flex-row items-start gap-[10px] pt-[10px] pb-3 ${at > 0 ? RULE : ""}`}>
          <View role="image" accessible accessibilityLabel={WORDS.checkProblem} class="h-[22px] w-4 shrink-0 justify-center">
            <Icon name="state-failed" color={token("err")} mark={token("sheet")} />
          </View>
          <View class="min-w-0 flex-1">
            <Text class="text-base leading-[22px] font-medium text-ink">{problem.area}</Text>
            <Text class="text-sm leading-5 font-medium text-ink">{problem.title}</Text>
            {problem.advice === undefined ? null : <Text class="mt-[2px] text-sm leading-5 text-mid">{problem.advice}</Text>}
          </View>
        </View>
      ))}
      <View class={props.view.problems.length > 0 ? `pt-1 ${RULE}` : ""}>
        {props.view.rows.map((row) => (
          <View testID={`card-check:${row.key}`} class="min-h-11 flex-row items-start gap-[10px] py-[6px]">
            <View role="image" accessible accessibilityLabel={WORDS.checkOk} class="h-[22px] w-4 shrink-0 justify-center">
              <Icon name="check" color={token("ok")} />
            </View>
            <View class="min-w-0 flex-1">
              <View class="flex-row items-baseline gap-2">
                <Text class="min-w-0 flex-1 text-base leading-[22px] font-medium text-ink">{row.name}</Text>
                {row.side === undefined ? null : <Text class="shrink-0 text-xs tabular-nums text-weak">{row.side}</Text>}
              </View>
              <Text class={SECOND}>{row.value}</Text>
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

/** The card of one chat. `presence` is the page's (see the desktop's); it keeps what it showed while it goes. */
export function CommandCard(props: {
  readonly cards: CommandCards;
  readonly scope: () => CardScope;
  readonly presence: ReturnType<typeof jumpPresence>;
  /** A line of a task was pressed: the task's chat and title. */
  readonly onOpen: (chat: string, title: string) => void;
}): JSX.Element {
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
  const body = computed(
    (): Body | undefined => {
      const shown = state();
      return shown === undefined ? undefined : bodyOf(shown, props.scope(), props.cards.opened(), now());
    },
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const name = computed(() => state()?.name ?? "/queues");
  const failure = computed(() => state()?.failure);
  const head = computed((): { readonly text: string; readonly bad: boolean } | undefined => {
    const shown = body();
    return shown?.name === "/doctor" ? { text: shown.view.head, bad: shown.view.bad } : undefined;
  });
  return (
    <View
      testID="command-card"
      role="region"
      accessibilityLabel={name()}
      style={[{ boxShadow: shadow("card") }, props.presence.style()]}
      class="w-full overflow-hidden rounded-(--radius-20) bg-lift"
    >
      <View class="h-11 flex-row items-center gap-[10px] pl-4">
        <Text style={codeStyle()} class="font-mono text-sm font-medium text-ink">
          {name()}
        </Text>
        {() => {
          const shown = head();
          return shown === undefined ? null : (
            <Text testID="card-head" class={`text-sm ${shown.bad ? "font-medium text-err" : "text-mid"}`}>
              {shown.text}
            </Text>
          );
        }}
        <View class="flex-1" />
        <Text class="text-xs text-weak">{WORDS.onlyYouSeeThis}</Text>
        <RoundButton icon="x" label={WORDS.close} testID="card-close" color={token("weak")} onPress={() => props.cards.close()} />
      </View>
      <View class="px-4 pb-3">
        {() => {
          const text = failure();
          return text === undefined ? null : (
            <View testID="card-failed" class="flex-row flex-wrap items-center gap-3 pb-2">
              <Text role="alert" class="text-sm text-err">
                {text}
              </Text>
              <ActionButton label={WORDS.tryAgain} kind="fill" compact testID="card-retry" onPress={() => props.cards.retry()} />
            </View>
          );
        }}
        {() => {
          const shown = body();
          if (shown === undefined) return failure() === undefined ? <Text class={SECOND}>…</Text> : null;
          if (shown.name === "/queues") return <Queues view={shown.view} opening={shown.opening} held={held} now={now} onOpen={props.onOpen} onMore={(queue) => props.cards.more(queue)} />;
          if (shown.name === "/today") return <Today groups={shown.view} onOpen={props.onOpen} />;
          if (shown.name === "/usage") return <UsageCard groups={shown.view.groups} />;
          return <Doctor view={shown.view} />;
        }}
      </View>
    </View>
  );
}
