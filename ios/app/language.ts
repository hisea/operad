// The language of the app is the phone's system language: Simplified Chinese
// when it is the first of the preferred languages, else English
// (desktop/src/logic/language.ts). There is no choice of its own.
import { computed, localeSettings } from "nsh";
import { systemLanguage } from "../../desktop/src/logic/language";
import { wordsFrom, type Language } from "../../desktop/src/logic/words";

/** The language the app is in. */
export const shownLanguage = computed((): Language => systemLanguage(localeSettings().languages));

/** Gives the words their language. */
export function followSystemLanguage(): void {
  wordsFrom(() => shownLanguage());
}
