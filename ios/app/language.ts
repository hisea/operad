// The language of the app: the choice kept on the phone (`system`, `en` or
// `zh-Hans`, the desktop's `LanguageChoice`) and the system's preferred
// languages, as a signal the words read. A missing or unknown value counts as
// following the system.
import { computed, localeSettings, signal, Storage } from "nsh";
import { isLanguageChoice, languageOf, type LanguageChoice } from "../../desktop/src/logic/language";
import { wordsFrom, type Language } from "../../desktop/src/logic/words";
import { LANGUAGE_KEY } from "./ports";

const choice = signal<LanguageChoice>("system");

/** The language the app is in: the choice, or the system's when the choice is `system`. */
export const shownLanguage = computed((): Language => languageOf(choice(), localeSettings().languages));

/** The choice made (`system` until the saved one is read). */
export function languageChoice(): LanguageChoice {
  return choice();
}

/** Reads the saved choice; a value the app does not know counts as following the system. */
export async function loadLanguage(): Promise<void> {
  try {
    const saved = await Storage.getItem(LANGUAGE_KEY);
    choice.set(isLanguageChoice(saved) ? saved : "system");
  } catch {
    choice.set("system");
  }
}

/** Chooses a language and keeps it on the phone: it takes effect at once, and is written after. */
export async function chooseLanguage(next: LanguageChoice): Promise<void> {
  choice.set(next);
  await Storage.setItem(LANGUAGE_KEY, next);
}

/** Gives the words their language. */
export function followSystemLanguage(): void {
  wordsFrom(() => shownLanguage());
}
