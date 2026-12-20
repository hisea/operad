// The person's fonts and interface scale: the choice in desktop.json as
// signals, which ./theme.ts lays over the theme (the fonts and sizes of the
// window follow at once) and the Fonts section changes. A choice takes effect
// when it is made; the file is written after, every other key kept.
import { signal } from "nsh";
import { lateGuard } from "../src/logic/lateread";
import { chooseFamily, chooseSize, chooseWeight, type FontChoice, type FontPart, type FontWeight, type Scale } from "../src/logic/fonts";
import { readFontChoice, readScale, writeFontChoice, writeScale } from "./ports";

const choice = signal<FontChoice>({});
const scale = signal<Scale>(100);
// A choice made while the file is still being read stays: the older read is not laid over it.
const choiceRead = lateGuard();
const scaleRead = lateGuard();

/** What the person chose for each part (nothing for a part that follows the theme). */
export const fontChoice = (): FontChoice => choice();

/** The interface scale in percent. */
export const interfaceScale = (): Scale => scale();

/** Reads the choices from desktop.json; a missing or broken field is the theme's. */
export async function loadFonts(): Promise<void> {
  await Promise.all([choiceRead.read(readFontChoice, (read) => choice.set(read)), scaleRead.read(readScale, (read) => scale.set(read))]);
}

function keep(next: FontChoice): void {
  choiceRead.changed();
  choice.set(next);
  void writeFontChoice(next);
}

export function chooseFontFamily(part: FontPart, family: string): void {
  keep(chooseFamily(choice(), part, family));
}

export function chooseFontSize(part: FontPart, size: number): void {
  keep(chooseSize(choice(), part, size));
}

export function chooseFontWeight(part: FontPart, weight: FontWeight): void {
  keep(chooseWeight(choice(), part, weight));
}

/** "Use the theme's fonts": removes every choice of fonts (the scale is its own choice). */
export function useThemeFonts(): void {
  keep({});
}

export function chooseScale(next: Scale): void {
  scaleRead.changed();
  scale.set(next);
  void writeScale(next);
}
