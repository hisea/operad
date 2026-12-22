/** A text another program wrote, as one line of a reason or a log: no hidden characters either, which `task-record.ts` leaves in. */
export function oneLine(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\p{Cf}+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
