/**
 * What a message field does while its message is sent, the same for every field of both apps. The field is emptied at
 * once and what was sent is held apart, so what is written or picked meanwhile is only the field's. A message the
 * server takes changes nothing more; one it refuses, or does not answer for, comes back in front of what is there.
 */
import type { Chip } from "./botfield";

/** A value a field holds, read and written: a signal of the views. */
export interface FieldValue<T> {
  (): T;
  set(value: T): void;
}

/**
 * Empties the field for a send and returns what puts the message back. `files` are the chips of a field that takes
 * files, `uploads` those of them the message takes; a chip it does not take (a failed one) stays.
 */
export function takeForSend(text: FieldValue<string>, files?: FieldValue<readonly Chip[]>, uploads: readonly string[] = []): () => void {
  const written = text();
  const taken = files === undefined ? [] : files().filter((chip) => chip.upload !== undefined && uploads.includes(chip.upload));
  text.set("");
  files?.set(files().filter((chip) => !taken.includes(chip)));
  return () => {
    const since = text();
    // A message of files alone has no text to set before what was written since.
    if (since === "") text.set(written);
    else if (written.trim() !== "") text.set(`${written}\n\n${since}`);
    files?.set([...taken, ...files()]);
  };
}
