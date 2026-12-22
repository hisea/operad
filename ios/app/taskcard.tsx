// The card of a task that waits for the person (board TaskPending): Checks,
// Review and After it on one raised card of radius 20, rows 46 tall with a
// hairline between them, a label of 76 and the value after it. A failed check
// says why under the card; a review that has findings lists them in its row.
import { Text, View } from "nsh";
import type { CheckResult, Review, TaskSummary } from "../../desktop/src/api/operad-api";
import { orderFindings } from "../../desktop/src/logic/chatpage";
import { logEnd } from "../../desktop/src/logic/phonesteps";
import { reviewIsOpen } from "../../desktop/src/logic/tasks";
import { STEP_WORDS, WORDS } from "../../desktop/src/logic/words";
import { shadow } from "../../desktop/app/raised";
import type { ChipEnv } from "../../desktop/app/taskchip";
import { codeStyle } from "../../desktop/app/typeface";
import { Findings } from "./transcript";

/** Whether the card has a row to show. */
export function hasCard(props: { readonly check?: CheckResult; readonly review?: Review; readonly dependents?: readonly TaskSummary[] }): boolean {
  return props.check !== undefined || props.review !== undefined || (props.dependents ?? []).length > 0;
}

const ROW = "min-h-[46px] flex-row gap-4";
const LABEL = "w-[76px] shrink-0 text-base leading-[22px] text-mid";
const HAIRLINE = "border-t border-ink/9";

export function TaskCard(props: {
  readonly check?: CheckResult;
  /** How long the latest finished check took; left out when the detail does not say. */
  readonly checkTook?: string;
  readonly review?: Review;
  readonly dependents?: readonly TaskSummary[];
  /** What the chips of task ids in the review's findings do. */
  readonly env?: ChipEnv;
}) {
  const { check, review } = props;
  const dependents = props.dependents ?? [];
  const hasChecks = check !== undefined;
  const hasAfter = dependents.length > 0;
  const findings = review?.findings === undefined ? [] : orderFindings(review.findings);
  const reviewText = review === undefined ? "" : reviewIsOpen(review) ? STEP_WORDS.review : WORDS.noFindings;
  const failure = check !== undefined && check.passed === false && (check.reason !== undefined || check.logTail !== undefined);
  if (!hasChecks && review === undefined && !hasAfter) return null;
  return (
    <View testID="task-metadata" class="gap-3">
      <View testID="task-card" style={{ boxShadow: shadow("card") }} class="rounded-(--radius-20) bg-lift px-4 py-[2px]">
        {check === undefined ? null : (
          <View testID="meta-checks" class={`${ROW} items-center`}>
            <Text class={LABEL}>{WORDS.checks}</Text>
            <Text class="min-w-0 flex-1 text-base leading-[22px] text-ink line-clamp-1">{check.passed ? WORDS.passed : WORDS.failed}</Text>
            {props.checkTook === undefined ? null : (
              <Text testID="check-took" class="shrink-0 text-sm tabular-nums text-mid">
                {props.checkTook}
              </Text>
            )}
          </View>
        )}
        {review === undefined ? null : (
          <View testID="meta-review" class={`${ROW} ${hasChecks ? HAIRLINE : ""} ${findings.length === 0 ? "items-center" : "items-start py-3"}`}>
            <Text class={LABEL}>{WORDS.review}</Text>
            {findings.length === 0 || reviewIsOpen(review) ? (
              <Text class="min-w-0 flex-1 text-base leading-[22px] text-ink line-clamp-1">{reviewText}</Text>
            ) : (
              <View class="min-w-0 flex-1">
                <Findings findings={findings} {...(props.env === undefined ? {} : { env: props.env })} />
              </View>
            )}
          </View>
        )}
        {hasAfter ? (
          <View testID="meta-after" class={`${ROW} ${hasChecks || review !== undefined ? HAIRLINE : ""} items-center`}>
            <Text class={LABEL}>{WORDS.afterIt}</Text>
            <Text class="min-w-0 flex-1 text-base leading-[22px] text-ink line-clamp-1">{WORDS.joined(dependents.map((task) => task.title ?? task.id))}</Text>
          </View>
        ) : null}
      </View>
      {failure ? (
        <View testID="check-failure" class="gap-2 rounded-(--radius-16) bg-fill px-4 py-[14px]">
          {check.reason === undefined ? null : (
            <Text testID="check-reason" class="text-base leading-[22px] text-ink">
              {check.reason}
            </Text>
          )}
          {check.logTail === undefined ? null : (
            <Text testID="check-log" style={codeStyle()} class="font-mono text-xs leading-[17px] text-mid">
              {logEnd(check.logTail)}
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}
