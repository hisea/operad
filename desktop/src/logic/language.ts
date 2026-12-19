// The language of the app: the choice in `desktop.json` (`"language"`:
// `system`, `en` or `zh-Hans`) and what the system's language gives.
import type { Language } from "./words";

export type LanguageChoice = "system" | Language;
export const LANGUAGE_CHOICES: readonly LanguageChoice[] = ["system", "en", "zh-Hans"];

/** Whether a settings value is one of the three choices. */
export function isLanguageChoice(value: unknown): value is LanguageChoice {
  return typeof value === "string" && (LANGUAGE_CHOICES as readonly string[]).includes(value);
}

/**
 * Whether a BCP 47 tag is Simplified Chinese: `zh`, `zh-CN`, `zh-SG`,
 * `zh-Hans-*`. Traditional (`zh-Hant-*`, `zh-TW`, `zh-HK`, `zh-MO`) is not.
 */
export function isSimplifiedChinese(tag: string): boolean {
  const parts = tag.toLowerCase().split(/[-_]/);
  if (parts[0] !== "zh") return false;
  const rest = parts.slice(1);
  if (rest.includes("hans")) return true;
  if (rest.includes("hant")) return false;
  return !rest.some((part) => part === "tw" || part === "hk" || part === "mo");
}

/** The language the system gives: its first preferred language, Simplified Chinese or else English. */
export function systemLanguage(languages: readonly string[]): Language {
  const first = languages[0];
  return first !== undefined && isSimplifiedChinese(first) ? "zh-Hans" : "en";
}

/** The language a choice shows, given the system's preferred languages. */
export function languageOf(choice: LanguageChoice, languages: readonly string[]): Language {
  return choice === "system" ? systemLanguage(languages) : choice;
}
