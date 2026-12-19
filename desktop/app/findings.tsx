import { Text, View } from "nsh";
import type { Finding } from "../src/api/operad-api";
import { isBadFinding } from "../src/logic/chatpage";
import { severityWord, WORDS } from "../src/logic/words";
import { codeStyle } from "./typeface";
import { Weak } from "./ui";

/** A review's findings rendered as a list (severity, summary, fix, file:line in mono), never raw JSON. */
export function FindingsList(props: { readonly findings: readonly Finding[] }) {
  if (props.findings.length === 0) {
    return (
      <View testID="findings-empty" class="py-1">
        <Weak text={WORDS.noFindings} />
      </View>
    );
  }
  return (
    <View testID="findings-list" class="w-full">
      {props.findings.map((finding, index) => (
        <View
          testID={`finding:${index}`}
          class={`flex-row gap-3 py-3 ${index > 0 ? "border-t border-edge" : "pt-1"}`}
        >
          <Text class={`w-[52px] shrink-0 text-(length:--fs-ui-13) leading-5 font-medium ${isBadFinding(finding) ? "text-err" : "text-weak"}`}>
            {severityWord(finding.severity)}
          </Text>
          <View class="min-w-0 flex-1">
            <Text class="text-sm leading-5 font-medium text-ink">{finding.summary}</Text>
            {finding.fix === "" ? null : <Text class="mt-0.5 text-(length:--fs-ui-13) leading-[19px] text-mid">{finding.fix}</Text>}
            <Text style={codeStyle()} class="mt-1 font-mono text-(length:--fs-code-12) leading-[17px] text-weak">{`${finding.file}:${finding.line}`}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}
