// What the card of /usage holds on the phone (boards PhoneUsage, PhoneUsageDark): the name and the share on one line,
// the bar and the reset under it. What it says is worked out by ../../desktop/src/logic/usage.ts, as on the desktop.
import { Text, token, View } from "nsh";
import { AgentIcon } from "../../desktop/app/agentmark";
import { agentMarkSource } from "../../desktop/src/logic/agentmarks";
import type { UsageGroup, UsageWindowRow, WindowState } from "../../desktop/src/logic/usage";
import { WORDS } from "../../desktop/src/logic/words";

const SHARE: Readonly<Record<WindowState, string>> = { plain: "text-ink", low: "font-medium text-warn", limit: "font-medium text-err" };
const FILL_OF: Readonly<Record<WindowState, string>> = { plain: "bg-mid", low: "bg-warn", limit: "bg-err" };

function Row(props: { readonly id: string; readonly row: UsageWindowRow; readonly old: boolean }) {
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
      <View class="h-[18px] flex-row items-center gap-3">
        <View testID={`usage-bar:${props.id}`} class="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-well" style={{ opacity: props.old ? 0.5 : 1, boxShadow: `inset 0 0 0 1px ${token("edge")}` }}>
          <View testID={`usage-fill:${props.id}`} style={{ width: `${row.share}%` }} class={`h-1.5 rounded-full ${FILL_OF[row.state]}`} />
        </View>
        <Text class="w-28 shrink-0 text-right text-xs tabular-nums text-weak">{row.reset ?? ""}</Text>
      </View>
    </View>
  );
}

function Group(props: { readonly group: UsageGroup; readonly rule: boolean }) {
  const { group } = props;
  return (
    <View testID={`usage:${group.key}`} class={props.rule ? "border-t border-ink/9" : ""}>
      <View role="header" accessible accessibilityLabel={WORDS.joined(group.plan === undefined ? [group.name] : [group.name, group.plan])} class="h-10 flex-row items-center gap-2">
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
        <Row id={`${group.key}:${at}`} row={row} old={group.old} />
      ))}
    </View>
  );
}

export function UsageCard(props: { readonly groups: readonly UsageGroup[] }) {
  return (
    <View>
      {props.groups.length === 0 ? <Text class="text-sm leading-5 text-mid">{WORDS.empty}</Text> : null}
      {props.groups.map((group, index) => (
        <Group group={group} rule={index > 0} />
      ))}
    </View>
  );
}
