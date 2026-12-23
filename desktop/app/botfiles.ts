// What the message field of a bot's chat holds besides the page: the text written and the files picked, kept by
// chat so that leaving the page and coming back finds them, and the work the files need (the upload of each, the
// removal of one that is taken back). The page reads the signals; nothing here draws.
import { readFile, stat } from "fs/promises";
import { signal } from "nsh";
import type { PasteEvent } from "nsh/types";
import {
  MAX_FILE_BYTES,
  fieldFiles,
  nameOfPasted,
  nameOfPath,
  pathOfFileUrl,
  pictureTypeOfName,
  type Chip,
  type Incoming,
} from "../src/logic/botfield";
import { WORDS } from "../src/logic/words";

const files = fieldFiles(() => ({ text: signal(""), chips: signal<readonly Chip[]>([]), caret: signal<number | undefined>(undefined) }));
/** What one chat's field holds. */
export type Held = ReturnType<typeof files.heldOf>;
export const { heldOf, addFiles, removeFile } = files;

/** A file of this computer by its `file:` URL, as a drop or a paste names it; undefined for any other URL. */
export async function incomingOfUrl(url: string): Promise<Incoming | undefined> {
  const path = pathOfFileUrl(url);
  if (path === undefined) return undefined;
  const name = nameOfPath(path);
  const type = pictureTypeOfName(name);
  try {
    const { size } = await stat(path);
    if (size > MAX_FILE_BYTES) return { name, size, type };
    const bytes = await readFile(path);
    return { name, size, type, blob: new Blob([bytes], { type }) };
  } catch {
    // The app reads only what its capabilities allow (the home folder): any other file is named and said not to have been read.
    return { name, size: 0, type, line: WORDS.failed };
  }
}

/** What a paste brought besides its text: pictures with their bytes, files too large to read, and files of this computer by URL. */
export async function incomingOfPaste(paste: Pick<PasteEvent, "files" | "tooLarge" | "uris">): Promise<readonly Incoming[]> {
  const found: Incoming[] = [
    ...paste.files.map((file) => ({ name: nameOfPasted(file.name, file.type), size: file.size, type: file.type, blob: file })),
    ...paste.tooLarge.map((file) => ({ name: nameOfPasted(file.name, file.type), size: file.size, type: file.type })),
  ];
  for (const url of paste.uris) {
    const one = await incomingOfUrl(url);
    if (one !== undefined) found.push(one);
  }
  return found;
}

/** What a drop brought: the files the platform read (the web), and files of this computer by URL. */
export async function incomingOfDrop(drop: {
  readonly uris: readonly string[];
  readonly files: readonly { readonly file: File | null; readonly name: string; readonly type: string; readonly size: number }[];
}): Promise<readonly Incoming[]> {
  const found: Incoming[] = drop.files.map((one) => ({ name: one.name, size: one.size, type: one.type, ...(one.file === null ? {} : { blob: one.file }) }));
  for (const url of drop.uris) {
    const one = await incomingOfUrl(url);
    if (one !== undefined) found.push(one);
  }
  return found;
}
