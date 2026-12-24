// What the card of /usage holds on the phone (boards PhoneUsage, PhoneUsageDark): the name and the share on one line,
// the bar and the reset under it. The reset's column is one width for the whole card, the board's or that of the longest
// text if that is more, so the bars are of one length; where it and a bar of 72 do not fit on one line, every row puts
// the text under its bar. What it says is worked out by ../../desktop/src/logic/usage.ts, as on the desktop.
import { Text, token, View, type Signal } from "nsh";
import { AgentIcon } from "../../desktop/app/agentmark";
import { agentMarkSource } from "../../desktop/src/logic/agentmarks";
import type { UsageGroup, UsageWindowRow, WindowState } from "../../desktop/src/logic/usage";
import { WORDS } from "../../desktop/src/logic/words";

const SHARE: Readonly<Record<WindowState, string>> = { plain: "text-ink", low: "font-medium text-warn", limit: "font-medium text-err" };
const FILL_OF: Readonly<Record<WindowState, string>> = { plain: "bg-mid", low: "bg-warn", limit: "bg-err" };

/** The board's width of the reset's column; a longer text widens it. */
const COLUMN = 112;
const RESET = "text-xs tabular-nums text-weak";

function Row(props: { readonly id: string; readonly row: UsageWindowRow; readonly old: boolean; readonly column: Signal<number> }) {
  const { row } = props;
  return (
    <View testID={`usage-row:${props.id}`} accessible accessibilityLabel={row.label} class="pt-2 pb-[10px]">
      <View class="flex-row gap-[10px]">
        <Text testID={`usage-name:${props.id}`} class={`min-w-0 flex-1 text-sm leading-5 line-clamp-1 ${props.old ? "text-weak" : "text-mid"}`}>
          {row.name}
        </Text>
        <Text testID={`usage-share:${props.id}`} class={`shrink-0 text-sm leading-5 tabular-nums ${props.old && row.state === "plain" ? "text-weak" : SHARE[row.state]}`}>
          {row.shareText}
        </Text>
      </View>
      <View class="flex-row flex-wrap items-center gap-x-3">
        <View class="h-[18px] min-w-[72px] flex-1 justify-center">
          <View testID={`usage-bar:${props.id}`} class="h-1.5 overflow-hidden rounded-full bg-well" style={{ opacity: props.old ? 0.5 : 1, boxShadow: `inset 0 0 0 1px ${token("edge")}` }}>
            <View testID={`usage-fill:${props.id}`} style={{ width: `${row.share}%` }} class={`h-1.5 rounded-full ${FILL_OF[row.state]}`} />
          </View>
        </View>
        <Text testID={`usage-reset:${props.id}`} class={`ml-auto shrink-0 text-right ${RESET}`} style={{ minWidth: Math.max(COLUMN, props.column()) }}>
          {row.reset ?? ""}
        </Text>
      </View>
    </View>
  );
}

function Group(props: { readonly group: UsageGroup; readonly rule: boolean; readonly column: Signal<number> }) {
  const { group } = props;
  return (
    <View testID={`usage:${group.key}`} class={props.rule ? "border-t border-ink/9" : ""}>
      <View role="header" accessible accessibilityLabel={WORDS.joined(group.plan === undefined ? [group.name] : [group.name, group.plan])} class="min-h-10 flex-row items-center gap-2">
        {agentMarkSource(group.key, token("mid")) === undefined ? null : <AgentIcon agent={group.key} color={token("mid")} />}
        <Text class="shrink-0 text-sm font-semibold text-ink">{group.name}</Text>
        {group.plan === undefined ? null : <Text class="min-w-0 shrink text-sm text-weak line-clamp-1">{group.plan}</Text>}
      </View>
      {group.note === undefined ? null : (
        <Text testID={`usage-note:${group.key}`} class={`-mt-[6px] mb-[10px] text-xs leading-4 ${group.rows.length > 0 ? "text-warn" : "text-weak"}`}>
          {group.note}
        </Text>
      )}
      {group.rows.map((row, at) => (
        <Row id={`${group.key}:${at}`} row={row} old={group.old} column={props.column} />
      ))}
    </View>
  );
}

/** Every reset text of the card, not seen: it is as wide as the longest, which is what the column has to hold. */
function Longest(props: { readonly groups: readonly UsageGroup[]; readonly column: Signal<number> }) {
  return (
    <View
      accessibilityElementsHidden
      style={{ pointerEvents: "none" }}
      class="absolute top-0 left-0 items-start opacity-0"
      onLayout={({ bounds }) => props.column.set(Math.ceil(bounds.size.width))}
    >
      {props.groups.flatMap((group) => group.rows.map((row) => <Text class={RESET}>{row.reset ?? ""}</Text>))}
    </View>
  );
}

/** `column` is the chat's card's: a card drawn again, a minute later, starts at the width it had. */
export function UsageCard(props: { readonly groups: readonly UsageGroup[]; readonly column: Signal<number> }) {
  return (
    <View>
      <Longest groups={props.groups} column={props.column} />
      {props.groups.length === 0 ? <Text class="text-sm leading-5 text-mid">{WORDS.empty}</Text> : null}
      {props.groups.map((group, index) => (
        <Group group={group} rule={index > 0} column={props.column} />
      ))}
    </View>
  );
}
