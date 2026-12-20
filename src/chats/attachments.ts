/** Copying attachments into a chat's folder and reading their records back. */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { isRecord } from "../platform/support.ts";
import { ChatAttachmentError } from "./errors.ts";
import type { Attachment, AttachmentInput } from "./types.ts";

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".zip": "application/zip",
};

/** The media type a file name's extension suggests. */
export function mediaTypeOf(name: string): string {
  return MEDIA_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";
}

/** A file name that is safe as one path segment; the extension is kept. */
export function safeFileName(name: string): string {
  const base = basename(name.replace(/\\/g, "/")).replace(/[^\p{L}\p{N}._ +-]/gu, "_").trim();
  const cut = base.slice(-100).replace(/^\.+/, "");
  return cut.length === 0 ? "file" : cut;
}

function validateInput(input: unknown): AttachmentInput {
  if (!isRecord(input)) throw new ChatAttachmentError("an attachment must be an object");
  const path = input.path;
  const bytes = input.bytes;
  const hasPath = typeof path === "string" && path.length > 0;
  const hasBytes = bytes instanceof Uint8Array;
  if (hasPath === hasBytes) {
    throw new ChatAttachmentError("an attachment needs exactly one of a path or bytes");
  }
  const name = input.name;
  if (name !== undefined && (typeof name !== "string" || name.length === 0)) {
    throw new ChatAttachmentError("an attachment name must be a non-empty string");
  }
  const type = input.type;
  if (type !== undefined && (typeof type !== "string" || type.length === 0)) {
    throw new ChatAttachmentError("an attachment type must be a non-empty string");
  }
  const caption = input.caption;
  if (caption !== undefined && typeof caption !== "string") {
    throw new ChatAttachmentError("an attachment caption must be a string");
  }
  return {
    ...(hasPath ? { path: path as string } : {}),
    ...(hasBytes ? { bytes: bytes as Uint8Array } : {}),
    ...(name === undefined ? {} : { name }),
    ...(type === undefined ? {} : { type }),
    ...(caption === undefined ? {} : { caption }),
  };
}

/** Where a message keeps its `index`th file: the chat and message ids and the name are made safe as path segments. */
export function attachmentTarget(root: string, chatId: string, messageId: string, index: number, name: string): string {
  return join(root, safeFileName(chatId), safeFileName(messageId), `${index}-${safeFileName(name)}`);
}

/** Copies the inputs into the chat's attachment folder and returns their stored records. */
export async function storeAttachments(
  root: string | undefined,
  chatId: string,
  messageId: string,
  inputs: readonly AttachmentInput[] | undefined,
  firstIndex = 0,
): Promise<readonly Attachment[]> {
  if (inputs === undefined || inputs.length === 0) return [];
  if (root === undefined || root.length === 0) {
    throw new ChatAttachmentError("an attachments folder is needed to store attachments");
  }
  const stored: Attachment[] = [];
  for (const [index, raw] of inputs.entries()) {
    const input = validateInput(raw);
    let data: Uint8Array;
    let defaultName: string;
    if (input.path !== undefined) {
      const source = resolve(input.path);
      try {
        data = await readFile(source);
      } catch {
        throw new ChatAttachmentError(`the attachment ${source} is not there`);
      }
      defaultName = basename(source);
    } else {
      data = input.bytes ?? new Uint8Array();
      defaultName = "file";
    }
    const name = safeFileName(input.name ?? defaultName);
    const type = input.type ?? mediaTypeOf(name);
    const caption = input.caption?.trim();
    const target = attachmentTarget(root, chatId, messageId, firstIndex + index, name);
    try {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
    } catch (error) {
      throw new ChatAttachmentError(
        `the attachment ${name} could not be stored: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    stored.push({
      path: target,
      name,
      type,
      size: data.byteLength,
      ...(caption === undefined || caption.length === 0 ? {} : { caption }),
    });
  }
  return stored;
}

/** Decodes the attachments a message fact carries. */
export function decodeAttachments(value: unknown): Attachment[] {
  if (!Array.isArray(value)) return [];
  const found: Attachment[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.path !== "string" || item.path.length === 0) continue;
    const name = typeof item.name === "string" ? item.name : basename(item.path);
    const type = typeof item.type === "string" ? item.type : mediaTypeOf(name);
    const size = typeof item.size === "number" && Number.isFinite(item.size) ? item.size : 0;
    const caption = typeof item.caption === "string" && item.caption.length > 0 ? item.caption : undefined;
    found.push({
      path: item.path,
      name,
      type,
      size,
      ...(caption === undefined ? {} : { caption }),
    });
  }
  return found;
}
