// The phone's text size (Settings, group Fonts): the desktop's steps and factor (desktop/src/logic/fonts.ts), kept on
// the phone beside the theme. Until the person chooses, the app follows the iPhone's own text size ("system"), which
// is not the same as 100 %: the iPhone has a size of its own. A value that cannot be read counts as "system".
import { effect, setFontScale, signal, Storage } from "nsh";
import { isScale, SCALES, textScale, type Scale } from "../../desktop/src/logic/fonts";
import { SCALE_KEY } from "./ports";

const choice = signal<Scale | undefined>(undefined);

/** The kept text, as a step: only whole digits that are one of the desktop's steps count. */
export function scaleOfKept(text: string | null | undefined): Scale | undefined {
  if (text === null || text === undefined || !/^\d+$/.test(text)) return undefined;
  const value = Number(text);
  return isScale(value) ? value : undefined;
}

/** The size the person chose, or undefined while the app follows the iPhone's. */
export function chosenScale(): Scale | undefined {
  return choice();
}

/** The step a button goes to from what is shown now (100 while the app follows the iPhone), or undefined at the end. */
export function stepScale(direction: -1 | 1): Scale | undefined {
  const at = SCALES.indexOf(choice() ?? 100);
  return SCALES[at + direction];
}

/** Reads what was kept; a value that cannot be read, or storage that fails, is "system". */
export async function loadScale(): Promise<void> {
  try {
    choice.set(scaleOfKept(await Storage.getItem(SCALE_KEY)));
  } catch {
    choice.set(undefined);
  }
}

/** Chooses a step, or (undefined) the iPhone's own size, shows it at once and keeps it. */
export async function keepScale(scale: Scale | undefined): Promise<void> {
  choice.set(scale);
  if (scale === undefined) await Storage.removeItem(SCALE_KEY);
  else await Storage.setItem(SCALE_KEY, String(scale));
}

/** Makes the chosen size nsh's, at once and for every page. */
export function applyScale(): void {
  effect(() => {
    const scale = choice();
    setFontScale(scale === undefined ? "system" : textScale(scale));
  });
}
