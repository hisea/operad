/** A text as one line: control characters and runs of space become one space. */
export function oneLine(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A text another program wrote, as one line of a reason or a log: no hidden (format) characters either, which `oneLine` leaves in. */
export function oneVisibleLine(text: string): string {
  return oneLine(text.replace(/\p{Cf}+/gu, " "));
}
