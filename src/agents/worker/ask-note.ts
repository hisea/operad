/** How a person's answers and note are written for an agent, alike for every harness. */

import { isRecord } from "../../platform/support.ts";

/** What a person did with one question, as one line of the form paragraph. */
function answerLine(question: string, answer: unknown): string {
  const record = isRecord(answer) ? answer : {};
  const labels = Array.isArray(record.choices)
    ? record.choices.filter((label): label is string => typeof label === "string")
    : [];
  const typed = typeof record.text === "string" && record.text.trim().length > 0 ? record.text.trim() : undefined;
  const given = [...labels, ...(typed === undefined ? [] : [typed])].join(", ");
  return `- ${flattenBreaks(question)}: ${record.skipped === true || given.length === 0 ? "(skipped)" : flattenBreaks(given)}`;
}

/** The `- question: answer` lines of a form's answers, in the form's order. */
export function answerLines(value: unknown, questionsValue: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const questions = new Map<string, string>();
  if (Array.isArray(questionsValue)) {
    for (const raw of questionsValue) {
      if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.text !== "string") continue;
      questions.set(raw.id, raw.text);
    }
  }
  const lines: string[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.id !== "string") continue;
    lines.push(answerLine(questions.get(raw.id) ?? raw.id, raw));
  }
  return lines.length === 0 ? undefined : lines.join("\n");
}

/** One line: a prompt or choice built from model output cannot end the paragraph. */
function flattenBreaks(text: string): string {
  return text.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ").trim();
}

/** The note as the person wrote it, every line behind a `> `. */
export function quotedNote(note: string): string {
  return note
    .split(/\r\n|[\r\n\u2028\u2029]/)
    .map((line) => `> ${line}`)
    .join("\n");
}
