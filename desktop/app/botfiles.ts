// What the message field of a bot's chat holds besides the page: the text written and the files picked, kept by
// chat so that leaving the page and coming back finds them, and the work the files need (the upload of each, the
// removal of one that is taken back). The page reads the signals; nothing here draws.
import { readFile, stat } from "fs/promises";
import { signal, type PickedFile, type Signal } from "nsh";
import type { PasteEvent } from "nsh/types";
import { OperadApiError, type OperadClient } from "../src/api/operad-api";
import {
  MAX_FILE_BYTES,
  MAX_PREVIEW_BYTES,
  isFileTooLargeLine,
  isPictureType,
  nameOfPasted,
  nameOfPath,
  pathOfFileUrl,
  pictureTypeOfName,
  pictureUrl,
  tooLarge,
  type Chip,
} from "../src/logic/botfield";
import { messageOf } from "../src/logic/host";
import { WORDS } from "../src/logic/words";

/** A file on its way into the message. */
export interface Incoming {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  /** Its bytes; none for a file too large to be read, or one that could not be. */
  readonly blob?: Blob;
  /** Why it cannot be sent, when it is known before an upload. */
  readonly line?: string;
}

/** What one chat's field holds. */
export interface Held {
  readonly text: Signal<string>;
  readonly chips: Signal<readonly Chip[]>;
}

const held = new Map<string, Held>();
const uploads = new Map<string, AbortController>();
let made = 0;

/** The text and the files of a chat's field: the same ones every time the page of that chat is opened. */
export function heldOf(chat: string): Held {
  const have = held.get(chat);
  if (have !== undefined) return have;
  const made: Held = { text: signal(""), chips: signal<readonly Chip[]>([]) };
  held.set(chat, made);
  return made;
}

function patch(chat: string, key: string, change: Partial<Chip>): void {
  heldOf(chat).chips.update((chips) => chips.map((chip) => (chip.key === key ? { ...chip, ...change } : chip)));
}

/** A file's chip: its upload begins at once, and the chip says how it stands. */
function begin(client: OperadClient, chat: string, file: Incoming): void {
  made += 1;
  const key = `file-${made}`;
  const { chips } = heldOf(chat);
  const base = { key, name: file.name, size: file.size, picture: isPictureType(file.type) };
  const refused = file.line ?? (tooLarge(file.size) ? WORDS.tooLarge : undefined);
  if (refused !== undefined || file.blob === undefined) {
    chips.update((now) => [...now, { ...base, state: "failed", line: refused ?? WORDS.failed }]);
    return;
  }
  const blob = file.blob;
  const controller = new AbortController();
  uploads.set(key, controller);
  chips.update((now) => [...now, { ...base, state: "uploading" }]);
  if (base.picture && file.size <= MAX_PREVIEW_BYTES) {
    void blob.arrayBuffer().then(
      (bytes) => {
        const preview = pictureUrl(new Uint8Array(bytes), file.type);
        if (preview !== undefined && chips().some((chip) => chip.key === key)) patch(chat, key, { preview });
      },
      () => undefined,
    );
  }
  void client.uploadFile(chat, blob, { name: file.name }, controller.signal).then(
    (kept) => {
      uploads.delete(key);
      // Taken back while it was on its way: what the server kept goes too.
      if (!chips().some((chip) => chip.key === key)) {
        void client.removeUpload(chat, kept.id).catch(() => undefined);
        return;
      }
      patch(chat, key, { state: "ready", upload: kept.id, picture: kept.picture });
    },
    (error: unknown) => {
      uploads.delete(key);
      if (controller.signal.aborted) return;
      patch(chat, key, { state: "failed", line: error instanceof OperadApiError && error.status === 413 && isFileTooLargeLine(error.message) ? WORDS.tooLarge : messageOf(error) });
    },
  );
}

/** Puts files into the message of a chat. */
export function addFiles(client: OperadClient, chat: string, files: readonly Incoming[]): void {
  for (const file of files) begin(client, chat, file);
}

/** Takes a file back: its upload stops, or what the server kept is deleted. */
export function removeFile(client: OperadClient, chat: string, key: string): void {
  const chip = heldOf(chat).chips().find((one) => one.key === key);
  if (chip === undefined) return;
  heldOf(chat).chips.update((now) => now.filter((one) => one.key !== key));
  uploads.get(key)?.abort();
  uploads.delete(key);
  if (chip.state === "ready" && chip.upload !== undefined) void client.removeUpload(chat, chip.upload).catch(() => undefined);
}

/** The message was sent: the files it took leave the field, the text too. A file that failed stays, with its line. */
export function sentFiles(chat: string, sent: readonly string[]): void {
  const now = heldOf(chat);
  now.chips.update((chips) => chips.filter((chip) => chip.upload === undefined || !sent.includes(chip.upload)));
  now.text.set("");
}

/** The files the system's dialog gave. */
export function incomingOfPicked(picked: readonly PickedFile[]): readonly Incoming[] {
  return picked.map((one) => ({
    name: one.name,
    size: one.size,
    type: one.type,
    ...(one.status === "read" && one.file !== null ? { blob: one.file } : {}),
  }));
}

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
