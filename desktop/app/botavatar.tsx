// The pixel pictures of bots: the Bot Avatar switch as a signal and the picture of a bot. The choice is kept by
// botavatarchoice.ts, so that a page that draws a picture does not bring the settings file along. The pictures are
// copies of the bot pictures of desktop/design/pixel, as an app ships only files of its own folder.
import { Image, signal } from "nsh";
import type { ImageAsset } from "nsh";
import type { JSX } from "nsh/types";
import bust1 from "./bots/bot-1-bust.png";
import head1 from "./bots/bot-1-head.png";
import bust2 from "./bots/bot-2-bust.png";
import head2 from "./bots/bot-2-head.png";
import bust3 from "./bots/bot-3-bust.png";
import head3 from "./bots/bot-3-head.png";
import { characterOf } from "../src/logic/botavatar";

/** The head is the sidebar's, the bust the title's. */
export type BotPart = "head" | "bust";

const CHARACTERS: readonly Readonly<Record<BotPart, ImageAsset>>[] = [
  { head: head1, bust: bust1 },
  { head: head2, bust: bust2 },
  { head: head3, bust: bust3 },
];

// The pictures' own sizes in points: they are drawn at 1 time and do not follow the interface scale, which would
// draw them at a part of a pixel.
const SIZES: Readonly<Record<BotPart, { readonly width: number; readonly height: number }>> = {
  head: { width: 20, height: 18 },
  bust: { width: 24, height: 26 },
};

/** Whether the switch is on. */
export const botAvatar = signal<boolean>(false);

/**
 * The picture of the bot `id`, null while the switch is off. It reads the switch: call it where a change may draw
 * again. It is decoration, hidden from the screen reader: the bot's name stands beside it.
 */
export function botPicture(id: string, part: BotPart): JSX.Element | null {
  if (!botAvatar()) return null;
  const character = CHARACTERS[characterOf(id, CHARACTERS.length)];
  if (character === undefined) return null;
  return (
    <Image
      testID={`avatar-${part}:${id}`}
      src={character[part]}
      importantForAccessibility="no-hide-descendants"
      style={{ ...SIZES[part], imageRendering: "pixelated" }}
    />
  );
}
