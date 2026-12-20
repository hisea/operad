// The person's fonts and interface scale: the choice in desktop.json as
// signals, which ./theme.ts lays over the theme (the fonts and sizes of the
// window follow at once) and the Fonts section changes. A choice takes effect
// when it is made; the file is written after, every other key kept. A choice
// made before the file has been read is laid over what is read, not instead of it
// (../src/logic/choicestore.ts).
import { signal } from "nsh";
import { ChoiceStore } from "../src/logic/choicestore";
import { chooseFamily, chooseSize, chooseWeight, type FontChoice, type FontPart, type FontWeight, type Scale } from "../src/logic/fonts";
import { readFontChoice, readScale, writeFontChoice, writeScale } from "./ports";

const choice = signal<FontChoice>({});
const scale = signal<Scale>(100);
const choices = new ChoiceStore<FontChoice>({}, readFontChoice, writeFontChoice, (next) => choice.set(next));
const scales = new ChoiceStore<Scale>(100, readScale, writeScale, (next) => scale.set(next));

/** What the person chose for each part (nothing for a part that follows the theme). */
export const fontChoice = (): FontChoice => choice();

/** The interface scale in percent. */
export const interfaceScale = (): Scale => scale();

/** Reads the choices from desktop.json; a missing or broken field is the theme's. */
export async function loadFonts(): Promise<void> {
  await Promise.all([choices.load(), scales.load()]);
}

export function chooseFontFamily(part: FontPart, family: string): void {
  choices.change((now) => chooseFamily(now, part, family));
}

export function chooseFontSize(part: FontPart, size: number): void {
  choices.change((now) => chooseSize(now, part, size));
}

export function chooseFontWeight(part: FontPart, weight: FontWeight): void {
  choices.change((now) => chooseWeight(now, part, weight));
}

/** "Use the theme's fonts": removes every choice of fonts (the scale is its own choice). */
export function useThemeFonts(): void {
  choices.change(() => ({}));
}

export function chooseScale(next: Scale): void {
  scales.change(() => next);
}
