// What the card of /usage holds (boards CommandUsage, CommandUsageDark): one group for each subscription, one row for
// each of its windows. The reset's column is one width for the whole card, the board's or that of the longest text if
// that is more, so the bars are of one length. What it says is worked out by ../src/logic/usage.ts; this draws it.
import { token, Text, View, type Signal } from "nsh";
import { agentMarkSource } from "../src/logic/agentmarks";
import type { UsageGroup, UsageWindowRow, WindowState } from "../src/logic/usage";
import { WORDS } from "../src/logic/words";
import { AgentIcon } from "./agentmark";
import { Weak } from "./ui";

/** A row's share and its bar: a low one in the colour of a warning, a used up one in that of an error. */
const SHARE: Readonly<Record<WindowState, string>> = { plain: "text-ink", low: "font-medium text-warn", limit: "font-medium text-err" };
const FILL_OF: Readonly<Record<WindowState, string>> = { plain: "bg-mid", low: "bg-warn", limit: "bg-err" };
/** The board's width of the reset's column. */
const COLUMN = "w-[calc(var(--u)*120)]";
const RESET = "text-xs tabular-nums text-weak";

function Row(props: { readonly id: string; readonly row: UsageWindowRow; readonly old: boolean; readonly column: Signal<number> }) {
  const { row } = props;
  return (
    <View testID={`usage-row:${props.id}`} accessible accessibilityLabel={row.label} class="h-7 flex-row items-center gap-[calc(var(--u)*12)]">
      <Text testID={`usage-name:${props.id}`} class={`w-[calc(var(--u)*160)] min-w-0 shrink text-(length:--fs-ui-13) leading-[18px] line-clamp-1 ${props.old ? "text-weak" : "text-mid"}`}>
        {row.name}
      </Text>
      <View testID={`usage-bar:${props.id}`} class="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-well" style={{ opacity: props.old ? 0.5 : 1, boxShadow: `inset 0 0 0 1px ${token("edge")}` }}>
        <View testID={`usage-fill:${props.id}`} style={{ width: `${row.share}%` }} class={`h-1.5 rounded-full ${FILL_OF[row.state]}`} />
      </View>
      <Text testID={`usage-share:${props.id}`} class={`w-[calc(var(--u)*96)] shrink-0 text-right text-(length:--fs-ui-13) leading-[18px] tabular-nums ${props.old && row.state === "plain" ? "text-weak" : SHARE[row.state]}`}>
        {row.shareText}
      </Text>
      <Text testID={`usage-reset:${props.id}`} class={`${COLUMN} shrink-0 text-right ${RESET}`} style={props.column() > 0 ? { width: props.column() } : {}}>
        {row.reset ?? ""}
      </Text>
    </View>
  );
}

function Group(props: { readonly group: UsageGroup; readonly rule: boolean; readonly column: Signal<number> }) {
  const { group } = props;
  return (
    <View testID={`usage:${group.key}`} class={`pt-[calc(var(--u)*2)] pb-[calc(var(--u)*6)] ${props.rule ? "border-t border-ink/9" : ""}`}>
      <View role="header" accessible accessibilityLabel={WORDS.joined(group.plan === undefined ? [group.name] : [group.name, group.plan])} class="h-8 flex-row items-center gap-[calc(var(--u)*8)]">
        {agentMarkSource(group.key, token("mid")) === undefined ? null : <AgentIcon agent={group.key} color={token("mid")} />}
        <Text class="shrink-0 text-(length:--fs-ui-13) leading-[18px] font-semibold text-ink">{group.name}</Text>
        {group.plan === undefined ? null : <Text class="shrink-0 text-(length:--fs-ui-13) leading-[18px] text-weak">{group.plan}</Text>}
        <View class="flex-1" />
        {group.note === undefined ? null : (
          <Text testID={`usage-note:${group.key}`} class={`min-w-0 shrink text-xs line-clamp-1 ${group.rows.length > 0 ? "text-warn" : "text-weak"}`}>
            {group.note}
          </Text>
        )}
      </View>
      {group.rows.map((row, at) => (
        <Row id={`${group.key}:${at}`} row={row} old={group.old} column={props.column} />
      ))}
    </View>
  );
}

/** Every reset text of the card, not seen: it is as wide as the longest, or as the board's column if that is more. */
function Longest(props: { readonly groups: readonly UsageGroup[]; readonly column: Signal<number> }) {
  return (
    <View
      accessibilityElementsHidden
      style={{ pointerEvents: "none" }}
      class="absolute top-0 left-0 items-start opacity-0"
      onLayout={({ bounds }) => props.column.set(Math.ceil(bounds.size.width))}
    >
      <View class={COLUMN} />
      {props.groups.flatMap((group) => group.rows.map((row) => <Text class={RESET}>{row.reset ?? ""}</Text>))}
    </View>
  );
}

/** `column` is the chat's card's: a card drawn again, a minute later, starts at the width it had. */
export function UsageCard(props: { readonly groups: readonly UsageGroup[]; readonly column: Signal<number> }) {
  return (
    <View>
      <Longest groups={props.groups} column={props.column} />
      {props.groups.length === 0 ? <Weak text={WORDS.empty} /> : null}
      {props.groups.map((group, index) => (
        <Group group={group} rule={index > 0} column={props.column} />
      ))}
    </View>
  );
}
