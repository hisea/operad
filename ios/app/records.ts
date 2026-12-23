// What a task reported and its result, as rows of its chat (no board draws
// them and the desktop shows neither): a report stands where its time puts it
// among the messages, the result after all of them. What the page shows
// already is not shown again.
import type { Report, TaskDetail } from "../../desktop/src/api/operad-api";
import type { ChatRow } from "../../desktop/src/logic/chatpage";

export type RecordRow =
  | { readonly kind: "report"; readonly key: string; readonly report: Report }
  | { readonly kind: "result"; readonly key: string; readonly text: string };

export type TaskRow = ChatRow | RecordRow;

export function reportRows(detail: Pick<TaskDetail, "reports"> | undefined): readonly RecordRow[] {
  return (detail?.reports ?? []).map((report, index) => ({ kind: "report", key: `report:${index}:${report.time}`, report }));
}

/** The result's row, unless it is one of the texts `shown` on the page. */
export function resultRow(result: string | undefined, shown: readonly string[]): RecordRow | undefined {
  const text = result?.trim() ?? "";
  if (text === "" || shown.some((other) => other.trim() === text)) return undefined;
  return { kind: "result", key: "result", text };
}

/** The chat's rows, oldest first, with the reports and the result: before the reply being written and the working line. */
export function placeRecords(rows: readonly ChatRow[], reports: readonly RecordRow[], result: RecordRow | undefined, earlier = false): readonly TaskRow[] {
  const placed: TaskRow[] = [];
  let next = 0;
  // A report from before the first message held, with older ones not read yet, waits for them.
  const first = rows.find((row) => row.kind === "message");
  if (earlier && first?.kind === "message") {
    for (let row = reports[next]; row?.kind === "report" && row.report.time < first.message.time; row = reports[next]) next += 1;
  }
  const reportsBefore = (time: number): void => {
    for (let row = reports[next]; row?.kind === "report" && row.report.time < time; row = reports[next]) {
      placed.push(row);
      next += 1;
    }
  };
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    reportsBefore(Infinity);
    if (result !== undefined) placed.push(result);
  };
  for (const row of rows) {
    if (row.kind === "message") reportsBefore(row.message.time);
    else if (row.kind === "output" || row.kind === "working") end();
    placed.push(row);
  }
  end();
  return placed;
}
