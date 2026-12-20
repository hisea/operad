// What the message field of a bot's chat holds besides the page, on the phone: the text written and the files picked,
// kept by chat so that leaving the page, or the app going to the background, finds them as they were, and the work
// the files need (the upload of each, the removal of one that is taken back). It is what desktop/app/botfiles.ts does
// with the same functions of desktop/src/logic/botfield.ts; the pickers are the system's (`Picker`), and what comes
// out of them is a `File` read by the app, never a path. The page reads the signals; nothing here draws.
import { signal, type PickedFile, type PickedImage, type Signal } from "nsh";
import { OperadApiError, type OperadClient } from "../../desktop/src/api/operad-api";
import { MAX_PREVIEW_BYTES, isFileTooLargeLine, isPictureType, pictureUrl, tooLarge, type Chip } from "../../desktop/src/logic/botfield";
import { messageOf } from "../../desktop/src/logic/host";
import { WORDS } from "../../desktop/src/logic/words";

/** A file on its way into the message. */
export interface Incoming {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  /** Its bytes; none for a file too large to be read. */
  readonly blob?: Blob;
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
  const now: Held = { text: signal(""), chips: signal<readonly Chip[]>([]) };
  held.set(chat, now);
  return now;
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
  if (tooLarge(file.size) || file.blob === undefined) {
    chips.update((now) => [...now, { ...base, state: "failed", line: tooLarge(file.size) ? WORDS.tooLarge : WORDS.failed }]);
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

/** The files the system's document picker gave. */
export function incomingOfPicked(picked: readonly PickedFile[]): readonly Incoming[] {
  return picked.map((one) => ({
    name: one.name,
    size: one.size,
    type: one.type,
    ...(one.status === "read" && one.file !== null ? { blob: one.file } : {}),
  }));
}

/** The pictures the system's photo picker gave. */
export function incomingOfPictures(picked: readonly PickedImage[]): readonly Incoming[] {
  return picked.map((one) => ({ name: one.file.name, size: one.file.size, type: one.file.type, blob: one.file }));
}
