// The language of the app: the choice in desktop.json and the system's
// language (nsh's `localeSettings().languages`, the system's preferred
// languages, most preferred first), as a signal the words read.
import { computed, localeSettings, signal } from "nsh";
import { languageOf, type LanguageChoice } from "../src/logic/language";
import { wordsFrom, type Language } from "../src/logic/words";
import { readLanguageChoice, writeLanguageChoice } from "./ports";

const choice = signal<LanguageChoice>("system");

/** The language the app is in: the choice, or the system's when the choice is `system`. */
export const shownLanguage = computed((): Language => languageOf(choice(), localeSettings().languages));

wordsFrom(() => shownLanguage());

/** The choice made (`system` until the file is read). */
export function languageChoice(): LanguageChoice {
  return choice();
}

/** Reads the choice from desktop.json. */
export async function loadLanguage(): Promise<void> {
  choice.set(await readLanguageChoice());
}

/** Takes effect at once; the file is written after, every other key kept. */
export async function chooseLanguage(next: LanguageChoice): Promise<void> {
  choice.set(next);
  await writeLanguageChoice(next);
}
