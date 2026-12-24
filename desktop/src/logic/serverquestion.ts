// A question the server itself asks a person (a project to add or to remove) says what it
// is about in rows, and its words are English whatever the language. The app shows the
// words it has a translation for, in the language in use, and the rest as they came.
import type { Question } from "../api/operad-api";
import { WORDS } from "./words";

/** One row of such a question: a label and what it says, the label in the language in use. */
export interface QuestionRow {
  readonly label: string;
  readonly value: string;
}

/** The server's English words and the app's word for each, read at each call so the language in use is followed. */
function known(): ReadonlyMap<string, string> {
  return new Map([
    ["Add this project?", WORDS.addProjectQuestion],
    ["Test command", WORDS.testCommand],
    ["Folder", WORDS.folder],
    ["Agent", WORDS.agent],
    ["Remove this project? Its folder stays on this computer.", WORDS.removeProjectLine],
    ...projectChoiceWords(),
    ...choiceWords(),
  ]);
}

/** The server's choices of a question to add or remove a project. An agent may offer the same words as its own. */
function projectChoiceWords(): ReadonlyMap<string, string> {
  return new Map([
    ["Add", WORDS.add],
    ["Don't add", WORDS.dontAdd],
    ["Remove", WORDS.remove],
    ["Cancel", WORDS.cancel],
  ]);
}

/** The server's labels of the choices of a command question and of a send, and the app's word for each. */
function choiceWords(): ReadonlyMap<string, string> {
  return new Map([
    ["Allow all in this chat", WORDS.allowAllInChat],
    ["allow_once", WORDS.allowOnce],
    ["reject_once", WORDS.dontAllow],
    ["send_once", WORDS.sendOnce],
  ]);
}

/**
 * A choice as the person reads it, in the language in use: the server's labels of a command
 * question and of a send on any question, those of a project only on the server's own
 * question, which is the one with rows. Any other label as it came. The label is what is sent.
 */
export function choiceWord(question: Pick<Question, "details">, label: string): string {
  const own = (question.details?.length ?? 0) > 0 ? projectChoiceWords().get(label) : undefined;
  return own ?? choiceWords().get(label) ?? label;
}

/** A word of the server's question in the language in use; any other text as it is. */
export function serverWord(text: string): string {
  return known().get(text) ?? text;
}

/** The question's title: for a question with rows its first line, otherwise all its text. */
export function questionHeading(question: Question): string {
  if (question.details === undefined || question.details.length === 0) return question.text;
  return serverWord(question.text.split("\n")[0] ?? question.text);
}

/** The rows of a question, with the labels it has words for in the language in use. */
export function questionRows(question: Question): readonly QuestionRow[] {
  return (question.details ?? []).map((detail) => ({ label: serverWord(detail.label), value: detail.value }));
}
