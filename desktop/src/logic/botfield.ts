// What the message field of a bot's chat decides without drawing anything: the chip of each file with its size
// and its line, what a send takes, whether a reply runs (so the send button is a stop button), and the small
// conversions the files need (a file URL to a path, bytes to a picture's data URL).
import { OperadApiError, type Message, type OperadClient } from "../api/operad-api";
import { speakerKindOf } from "./chatpage";
import { messageOf } from "./host";
import { WORDS } from "./words";

/** The largest file a message takes (the server's limit): 25 MB. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Pictures up to this size show in their chip; a larger one has the file mark. */
export const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;

/** How a file stands in the field. */
export type ChipState = "uploading" | "ready" | "failed";

/** One file of the message being written. */
export interface Chip {
  /** Names the chip in this window; the server's id is `upload`. */
  readonly key: string;
  readonly name: string;
  readonly size: number;
  readonly picture: boolean;
  readonly state: ChipState;
  /** The server's id of the upload, once it is kept. */
  readonly upload?: string;
  /** Why the file cannot be sent, when it cannot. */
  readonly line?: string;
  /** A picture's own small image, as a data URL. */
  readonly preview?: string;
}

/** `482 KB`, `1.2 MB`, `12 B`: a size as the chip says it. */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return WORDS.fileSize(String(bytes), "B");
  const kilo = bytes / 1024;
  if (Math.round(kilo) < 1024) return WORDS.fileSize(String(Math.round(kilo)), "KB");
  const mega = bytes / (1024 * 1024);
  return WORDS.fileSize(mega < 10 ? mega.toFixed(1) : String(Math.round(mega)), "MB");
}

/** The second line of a chip: its size once it is kept, that it uploads, or why it cannot be sent. */
export function chipLine(chip: Chip): string {
  if (chip.state === "uploading") return WORDS.uploading;
  if (chip.state === "failed") return chip.line ?? WORDS.failed;
  return sizeText(chip.size);
}

/** Whether a media type is a picture. */
export function isPictureType(type: string): boolean {
  return type.toLowerCase().startsWith("image/");
}

const PICTURE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

/** The picture type a file's name says, or "" for any other file: the name is all a file read from a path has. */
export function pictureTypeOfName(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : (PICTURE_TYPES[name.slice(dot + 1).toLowerCase()] ?? "");
}

/** Whether a refusal of the server is the one of a single file over 25 MB (it refuses with 413 also for too many files or too many bytes together). */
export function isFileTooLargeLine(line: string): boolean {
  return /\ba file may be at most\b/i.test(line);
}

/** Whether a message may not take a file this large. */
export function tooLarge(size: number): boolean {
  return size > MAX_FILE_BYTES;
}

/** Whether a file is still on its way to the server: the message cannot be sent yet. */
export function uploading(chips: readonly Chip[]): boolean {
  return chips.some((chip) => chip.state === "uploading");
}

/** What a send takes: the text and the files kept. Nothing while the files upload, while an input method composes, or when there is nothing to send. */
export function outgoing(text: string, composing: boolean, chips: readonly Chip[]): { readonly text?: string; readonly uploads: readonly string[] } | undefined {
  if (composing || uploading(chips)) return undefined;
  const typed = text.trim();
  const uploads = chips.flatMap((chip) => (chip.state === "ready" && chip.upload !== undefined ? [chip.upload] : []));
  if (typed === "" && uploads.length === 0) return undefined;
  return { ...(typed === "" ? {} : { text: typed }), uploads };
}

/** Whether the field holds nothing to send: no text and no file that is on its way or kept (a file that failed is only a line). */
export function fieldEmpty(text: string, chips: readonly Chip[]): boolean {
  return text.trim() === "" && chips.every((chip) => chip.state === "failed");
}

/**
 * Whether a reply runs now: the stream brings its words or steps, or the last message is the person's and nothing
 * answered it, or a round that waited has got its place. `quiet` is the message a stop ended the reply to: its reply is
 * over.
 */
export function replyRuns(
  view: { readonly messages: readonly Message[]; readonly output: string; readonly steps: readonly unknown[]; readonly gotPlace?: true },
  quiet: string | undefined,
): boolean {
  if (view.gotPlace === true) return true;
  if (view.output !== "" || view.steps.length > 0) return true;
  const last = view.messages.at(-1);
  return last !== undefined && speakerKindOf(last) === "person" && last.id !== quiet;
}

// When each chat's running turn began, and the person's message it answers: a page opened again counts on.
const turns = new Map<string, { readonly after: string; readonly at: number }>();

/**
 * When the turn of a chat with no task began, on the app's clock: the moment it was first seen to run; null while none
 * runs. `previous` is what the page had. It is kept by chat until the turn is seen to have ended, or the person's last
 * message is another one. None runs while the round waits for a place: its time begins when it has one.
 */
export function turnStartIn(
  chat: string,
  view: { readonly task?: unknown; readonly messages: readonly Message[]; readonly output: string; readonly steps: readonly unknown[]; readonly waitsForPlace?: true; readonly gotPlace?: true },
  quiet: string | undefined,
  previous: number | null | undefined,
  now: number,
): number | null {
  if (view.task !== undefined || view.waitsForPlace === true || !replyRuns(view, quiet)) {
    turns.delete(chat);
    return null;
  }
  const after = view.messages.findLast((message) => speakerKindOf(message) === "person")?.id ?? "";
  const kept = turns.get(chat);
  const at = previous ?? (kept?.after === after ? kept.at : now);
  turns.set(chat, { after, at });
  return at;
}

/** The path a `file:` URL names, or undefined for any other URL. */
export function pathOfFileUrl(url: string): string | undefined {
  if (!url.toLowerCase().startsWith("file:")) return undefined;
  const rest = url.slice("file:".length).replace(/^\/\/(localhost)?/i, "");
  const path = rest.split(/[?#]/)[0] ?? "";
  try {
    const decoded = decodeURIComponent(path);
    // `/C:/Users/x` is a Windows path.
    return /^\/[A-Za-z]:\//.test(decoded) ? decoded.slice(1) : decoded;
  } catch {
    return undefined;
  }
}

/** The last part of a path, whichever separator it uses. */
export function nameOfPath(path: string): string {
  return path.split(/[\\/]/).filter((part) => part !== "").at(-1) ?? path;
}

/** The name of a file that comes with none (a pasted picture): what its type says it is. */
export function nameOfPasted(name: string, type: string): string {
  if (name !== "") return name;
  const kind = type.split("/")[1]?.split(/[+;]/)[0] ?? "";
  return `image.${kind === "" ? "png" : kind}`;
}

const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** The bytes as base64, for a data URL (the runtime's own encoder is not relied on). */
export function base64Of(bytes: Uint8Array): string {
  const out: string[] = [];
  for (let at = 0; at < bytes.length; at += 3) {
    const a = bytes[at] ?? 0;
    const b = bytes[at + 1] ?? 0;
    const c = bytes[at + 2] ?? 0;
    const group = (a << 16) | (b << 8) | c;
    out.push(DIGITS.charAt((group >> 18) & 63), DIGITS.charAt((group >> 12) & 63), at + 1 < bytes.length ? DIGITS.charAt((group >> 6) & 63) : "=", at + 2 < bytes.length ? DIGITS.charAt(group & 63) : "=");
  }
  return out.join("");
}

/** A picture's data URL, or undefined when its type is not a picture's. */
export function pictureUrl(bytes: Uint8Array, type: string): string | undefined {
  return isPictureType(type) && bytes.length > 0 ? `data:${type};base64,${base64Of(bytes)}` : undefined;
}

/**
 * A message's file as a picture to draw, or undefined when it cannot be had: the request failed or was aborted, or its
 * body broke or was aborted after the answer came (that is the request's failure too), or it is no picture. It never rejects.
 */
export async function readPicture(read: () => Promise<Response>, type: string): Promise<string | undefined> {
  try {
    const response = await read();
    return pictureUrl(new Uint8Array(await response.arrayBuffer()), type);
  } catch {
    return undefined;
  }
}

/** Where the keyboard focus goes when a chip is removed: the chip after it, else the one before it, else (undefined) the text. */
export function focusAfterRemoval(chips: readonly Chip[], removed: string): string | undefined {
  const at = chips.findIndex((chip) => chip.key === removed);
  if (at < 0) return undefined;
  return (chips[at + 1] ?? chips[at - 1])?.key;
}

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

/** The chips of one field, in the app's own signal. */
export interface Chips {
  (): readonly Chip[];
  update(change: (now: readonly Chip[]) => readonly Chip[]): void;
}

/**
 * What each chat's field holds besides the page, and the work its files need: each app makes one, giving what a new
 * field holds in its own signals.
 */
export function fieldFiles<Held extends { readonly chips: Chips }>(empty: () => Held) {
  const held = new Map<string, Held>();
  const uploads = new Map<string, AbortController>();
  let made = 0;

  /** The text and the files of a chat's field: the same ones every time the page of that chat is opened. */
  function heldOf(chat: string): Held {
    const have = held.get(chat);
    if (have !== undefined) return have;
    const now = empty();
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
  function addFiles(client: OperadClient, chat: string, files: readonly Incoming[]): void {
    for (const file of files) begin(client, chat, file);
  }

  /** Takes a file back: its upload stops, or what the server kept is deleted. */
  function removeFile(client: OperadClient, chat: string, key: string): void {
    const chip = heldOf(chat).chips().find((one) => one.key === key);
    if (chip === undefined) return;
    heldOf(chat).chips.update((now) => now.filter((one) => one.key !== key));
    uploads.get(key)?.abort();
    uploads.delete(key);
    if (chip.state === "ready" && chip.upload !== undefined) void client.removeUpload(chat, chip.upload).catch(() => undefined);
  }

  return { heldOf, addFiles, removeFile };
}

/** The files the system's dialog gave. */
export function incomingOfPicked(picked: readonly { readonly name: string; readonly size: number; readonly type: string; readonly status: string; readonly file: File | null }[]): readonly Incoming[] {
  return picked.map((one) => ({
    name: one.name,
    size: one.size,
    type: one.type,
    ...(one.status === "read" && one.file !== null ? { blob: one.file } : {}),
  }));
}

/** Runs an action of a waiting line unless one is running; false when it was not run or did not work. */
export async function oneAtATime(busy: { (): boolean; set(value: boolean): void }, run: () => Promise<boolean>): Promise<boolean> {
  if (busy()) return false;
  busy.set(true);
  try {
    return await run();
  } finally {
    busy.set(false);
  }
}
