// What the message field of a bot's chat holds besides the page, on the phone: the text written and the files picked,
// kept by chat so that leaving the page, or the app going to the background, finds them as they were, and the work
// the files need (the upload of each, the removal of one that is taken back). That work is
// desktop/src/logic/botfield.ts, as on the desktop; the pickers are the system's (`Picker`), and what comes
// out of them is a `File` read by the app, never a path. The page reads the signals; nothing here draws.
import { signal, type PickedImage } from "nsh";
import { fieldFiles, type Chip, type Incoming } from "../../desktop/src/logic/botfield";

const files = fieldFiles(() => ({ text: signal(""), chips: signal<readonly Chip[]>([]), caret: signal<number | undefined>(undefined) }));
/** What one chat's field holds. */
export type Held = ReturnType<typeof files.heldOf>;
export const { heldOf, addFiles, removeFile } = files;

/** The pictures the system's photo picker gave. */
export function incomingOfPictures(picked: readonly PickedImage[]): readonly Incoming[] {
  return picked.map((one) => ({ name: one.file.name, size: one.file.size, type: one.file.type, blob: one.file }));
}
