import { Text, View } from "nsh";
import type { Finding } from "../src/api/operad-api";
import type { DiagramGround } from "../src/logic/diagramtheme";
import { isBadFinding } from "../src/logic/chatpage";
import { severityWord, WORDS } from "../src/logic/words";
import { codeStyle } from "./typeface";
import { Markdown } from "./chat";
import type { ChipEnv } from "./taskchip";
import { Weak } from "./ui";

/** A review's findings rendered as a list (severity, summary, fix, file:line in mono), never raw JSON. */
export function FindingsList(props: { readonly findings: readonly Finding[]; readonly env?: ChipEnv; readonly ground?: DiagramGround }) {
  if (props.findings.length === 0) {
    return (
      <View testID="findings-empty" class="py-[calc(var(--u)*4)]">
        <Weak text={WORDS.noFindings} />
      </View>
    );
  }
  return (
    <View testID="findings-list" class="w-full">
      {props.findings.map((finding, index) => (
        <View
          testID={`finding:${index}`}
          class={`flex-row gap-[calc(var(--u)*12)] py-[calc(var(--u)*12)] ${index > 0 ? "border-t border-edge" : "pt-[calc(var(--u)*4)]"}`}
        >
          <Text class={`w-[52px] shrink-0 text-(length:--fs-ui-13) leading-5 font-medium ${isBadFinding(finding) ? "text-err" : "text-weak"}`}>
            {severityWord(finding.severity)}
          </Text>
          <View class="min-w-0 flex-1">
            {props.env === undefined ? (
              <Text class="text-sm leading-5 font-medium text-ink">{finding.summary}</Text>
            ) : (
              <Markdown text={finding.summary} env={props.env} {...(props.ground === undefined ? {} : { ground: props.ground })} rootClass="text-sm leading-5 font-medium text-ink" />
            )}
            {finding.fix === "" ? null : props.env === undefined ? (
              <Text class="mt-[calc(var(--u)*2)] text-(length:--fs-ui-13) leading-[19px] text-mid">{finding.fix}</Text>
            ) : (
              <View class="mt-[calc(var(--u)*2)]">
                <Markdown text={finding.fix} env={props.env} {...(props.ground === undefined ? {} : { ground: props.ground })} quiet />
              </View>
            )}
            <Text style={codeStyle()} class="mt-[calc(var(--u)*4)] font-mono text-(length:--fs-code-12) leading-[17px] text-weak">{`${finding.file}:${finding.line}`}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}
