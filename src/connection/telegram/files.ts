/**
 * Files a person sends in Telegram: which media a message carries, and how each
 * one is fetched into a chat attachment. The file URL holds the bot token, so
 * this module never puts a URL into a name, a fact or a line; the Bot API
 * redacts anything it reports about a failed fetch.
 */

import { basename } from "node:path";
import { mediaTypeOf, safeFileName } from "../../chats/attachments.ts";
import { messageOf } from "../../platform/support.ts";
import { BotApiError, type BotApi, type TelegramDocument, type TelegramMessage, type TelegramPhotoSize } from "./api.ts";

/** The largest file a message may carry, as the old package had it. */
export const FILE_LIMIT_BYTES = 20 * 1024 * 1024;

/** The limit as the line to the person writes it. */
export const FILE_LIMIT_LABEL = `${Math.floor(FILE_LIMIT_BYTES / (1024 * 1024))} MB`;

/** One file a message carries, before Telegram names its path. */
export interface TelegramMedia {
  readonly fileId: string;
  /** The name Telegram gives, when it gives one; a document does. */
  readonly name?: string | undefined;
  /** The size Telegram reports, when it does. */
  readonly size?: number | undefined;
  /** The media type Telegram gives, when it does. */
  readonly mimeType?: string | undefined;
  /** What it is, used when Telegram gives no name yet. */
  readonly kind: "photo" | "document" | "video" | "audio" | "voice";
}

/** The largest photo size: the one Telegram itself marks as the biggest. */
function largestPhoto(photo: readonly TelegramPhotoSize[]): TelegramPhotoSize | undefined {
  let largest: TelegramPhotoSize | undefined;
  for (const size of photo) {
    if (largest === undefined) {
      largest = size;
      continue;
    }
    const bySize = (size.file_size ?? 0) - (largest.file_size ?? 0);
    const byArea = size.width * size.height - largest.width * largest.height;
    if (bySize > 0 || (bySize === 0 && byArea > 0)) largest = size;
  }
  return largest;
}

function mediaOfFile(
  kind: TelegramMedia["kind"],
  file: TelegramDocument | undefined,
): TelegramMedia[] {
  if (file === undefined) return [];
  return [
    {
      fileId: file.file_id,
      ...(file.file_name === undefined ? {} : { name: file.file_name }),
      ...(file.file_size === undefined ? {} : { size: file.file_size }),
      ...(file.mime_type === undefined ? {} : { mimeType: file.mime_type }),
      kind,
    },
  ];
}

/** Every file a message carries, in the order the message gives them. */
export function mediaOf(message: TelegramMessage): readonly TelegramMedia[] {
  const found: TelegramMedia[] = [];
  const photo = message.photo === undefined ? undefined : largestPhoto(message.photo);
  if (photo !== undefined) {
    found.push({
      fileId: photo.file_id,
      ...(photo.file_size === undefined ? {} : { size: photo.file_size }),
      kind: "photo",
    });
  }
  found.push(...mediaOfFile("document", message.document));
  found.push(...mediaOfFile("video", message.video));
  found.push(...mediaOfFile("audio", message.audio));
  found.push(...mediaOfFile("voice", message.voice));
  return found;
}

/** The one line a person reads when a file is too large for an attachment. */
export function tooLargeLine(name: string): string {
  return `${safeFileName(name)} is larger than the ${FILE_LIMIT_LABEL} limit; it was not downloaded.`;
}

/** The one line a person reads when a file could not be fetched. */
export function failedLine(name: string): string {
  return `${safeFileName(name)} could not be downloaded.`;
}

/** What fetching one file came to. */
export type MediaOutcome =
  | {
      readonly ok: true;
      readonly name: string;
      readonly bytes: Uint8Array;
      readonly type: string;
    }
  | { readonly ok: false; readonly reason: "too-large" | "failed"; readonly name: string };

/** A stop is not a failed download: it must leave the update for the next run. */
function throwIfStopped(signal: AbortSignal): void {
  if (signal.aborted) throw new Error("the Telegram source stopped");
}

/** A name Telegram gave, made safe and with a plain fallback. */
function nameOf(media: TelegramMedia, path: string | undefined, messageId: number): string {
  const given = media.name ?? (path === undefined ? undefined : basename(path));
  return safeFileName(given === undefined || given.length === 0 ? `${media.kind}-${messageId}` : given);
}

/** Fetches one file's bytes; a failure keeps the rest of the message. */
export async function downloadMedia(options: {
  readonly api: BotApi;
  readonly media: TelegramMedia;
  readonly messageId: number;
  readonly signal: AbortSignal;
  /** Why a file failed, for the operator; the line to the person says only the name. */
  readonly log?: ((line: string) => Promise<void>) | undefined;
}): Promise<MediaOutcome> {
  const { api, media, messageId, signal, log } = options;
  throwIfStopped(signal);
  const before = nameOf(media, undefined, messageId);
  if (media.size !== undefined && media.size > FILE_LIMIT_BYTES) {
    return { ok: false, reason: "too-large", name: before };
  }
  let file: { readonly filePath: string; readonly fileSize?: number | undefined };
  try {
    file = await api.getFile({ fileId: media.fileId, signal });
  } catch (error) {
    throwIfStopped(signal);
    await log?.(`could not name the file ${before}: ${messageOf(error)}`);
    return { ok: false, reason: "failed", name: before };
  }
  throwIfStopped(signal);
  const name = nameOf(media, file.filePath, messageId);
  const known = file.fileSize ?? media.size;
  if (known !== undefined && known > FILE_LIMIT_BYTES) {
    return { ok: false, reason: "too-large", name };
  }
  let bytes: Uint8Array;
  try {
    bytes = await api.downloadFile({ filePath: file.filePath, signal, maxBytes: FILE_LIMIT_BYTES });
  } catch (error) {
    throwIfStopped(signal);
    if (error instanceof BotApiError && error.tooLarge) {
      return { ok: false, reason: "too-large", name };
    }
    await log?.(`could not download the file ${name}: ${messageOf(error)}`);
    return { ok: false, reason: "failed", name };
  }
  throwIfStopped(signal);
  if (bytes.byteLength > FILE_LIMIT_BYTES) {
    return { ok: false, reason: "too-large", name };
  }
  return {
    ok: true,
    name,
    bytes,
    type: media.mimeType ?? mediaTypeOf(name),
  };
}
