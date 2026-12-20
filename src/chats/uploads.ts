/**
 * Files uploaded to a chat before the message that carries them. An upload is
 * a file on disk under a random id, with its name kept in memory only: the
 * name from outside never decides a path, and nothing of it outlives a restart.
 * An upload no message takes is deleted after a time.
 */

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { systemClock, type Clock } from "../platform/index.ts";
import { mediaTypeOf, safeFileName } from "./attachments.ts";
import { ChatAttachmentError, ChatInputError, ChatUploadLimitError } from "./errors.ts";

/** The most a file may be, in bytes (25 MB). */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
/** The most files one message may carry, and the most a chat may hold waiting for one. */
export const MAX_UPLOADS = 10;
/** The most the files of one message, or the files waiting in one chat, may add up to. */
export const MAX_UPLOADS_TOTAL_BYTES = 100 * 1024 * 1024;
/** How long an upload no message takes is kept. */
export const UPLOAD_TTL_MS = 60 * 60 * 1000;

/** A file waiting for the message that will carry it. */
export interface ChatUpload {
  readonly id: string;
  readonly name: string;
  /** The media type the name suggests; what the sender claimed is never read. */
  readonly type: string;
  readonly size: number;
  /** Whether the file is a picture. */
  readonly picture: boolean;
}

/** One place of a chat's ten, claimed for a file still arriving. */
export interface UploadClaim {
  /** The most bytes the body may have. */
  readonly limit: number;
  /** Keeps the whole body under the claim; the claim is then the file's. */
  store(name: string, bytes: Uint8Array): Promise<ChatUpload>;
  /** Gives the place back; it does nothing once the file is stored or the claim was given back. */
  release(): void;
}

interface Held extends ChatUpload {
  readonly chat: string;
  readonly path: string;
  readonly timer: unknown;
}

/** Whether a media type is a picture. */
export function isPicture(type: string): boolean {
  return type.startsWith("image/");
}

function unref(handle: unknown): void {
  if (typeof handle === "object" && handle !== null && "unref" in handle && typeof handle.unref === "function") {
    handle.unref();
  }
}

function publicUpload(item: ChatUpload): ChatUpload {
  return { id: item.id, name: item.name, type: item.type, size: item.size, picture: item.picture };
}

export class Uploads {
  private readonly held = new Map<string, Held>();
  private readonly ready: Promise<void>;
  /** What uploads still being written have claimed, by chat, so parallel uploads see each other. */
  private readonly reserved = new Map<string, { files: number; bytes: number }>();

  constructor(
    private readonly root: string,
    private readonly clock: Clock = systemClock,
    private readonly ttlMs: number = UPLOAD_TTL_MS,
  ) {
    // What a run before this one left is gone: no name of it is kept.
    this.ready = rm(root, { recursive: true, force: true });
  }

  /** What a chat holds now. */
  waiting(chat: string): readonly ChatUpload[] {
    return [...this.held.values()].filter((item) => item.chat === chat).map(publicUpload);
  }

  /** How many more files, and bytes, a chat may hold, claims of uploads still arriving included. */
  room(chat: string): { readonly files: number; readonly bytes: number } {
    const waiting = this.waiting(chat);
    const claimed = this.reserved.get(chat) ?? { files: 0, bytes: 0 };
    return {
      files: MAX_UPLOADS - waiting.length - claimed.files,
      bytes: MAX_UPLOADS_TOTAL_BYTES - waiting.reduce((sum, item) => sum + item.size, 0) - claimed.bytes,
    };
  }

  /**
   * Claims one place of the ten and its bytes for a file about to arrive, before
   * any of its body is read. With a declared length the claim is that many bytes;
   * without one it is what is left for one file. Past the room it throws, so a
   * refusal never costs a read. The claim is given back by `release`, which the
   * caller runs on every end; `store` turns it into the held file.
   */
  async begin(chat: string, declared?: number): Promise<UploadClaim> {
    await this.ready;
    const room = this.room(chat);
    if (room.files <= 0) throw new ChatUploadLimitError(`a message may carry at most ${MAX_UPLOADS} files`);
    if (declared !== undefined && declared > MAX_UPLOAD_BYTES) throw new ChatUploadLimitError("a file may be at most 25 MB");
    const wanted = declared ?? MAX_UPLOAD_BYTES;
    if (declared !== undefined ? declared > room.bytes : room.bytes <= 0) {
      throw new ChatUploadLimitError("the files of a message may add up to at most 100 MB");
    }
    let size = Math.min(wanted, room.bytes);
    const reserved = this.reserved.get(chat) ?? { files: 0, bytes: 0 };
    reserved.files += 1;
    reserved.bytes += size;
    this.reserved.set(chat, reserved);
    let open = true;
    const release = (): void => {
      if (!open) return;
      open = false;
      reserved.files -= 1;
      reserved.bytes -= size;
      if (reserved.files === 0) this.reserved.delete(chat);
    };
    return {
      limit: size,
      release,
      store: async (name, bytes) => {
        if (!open) throw new ChatAttachmentError("the file's place was given back");
        if (bytes.byteLength === 0) throw new ChatInputError("a file must not be empty");
        if (bytes.byteLength > size) throw new ChatUploadLimitError("a file may be at most 25 MB");
        // The body is whole: the claim shrinks to what arrived.
        reserved.bytes -= size - bytes.byteLength;
        size = bytes.byteLength;
        const id = `u-${randomUUID()}`;
        const path = join(this.root, id);
        try {
          await mkdir(this.root, { recursive: true });
          await writeFile(path, bytes);
        } catch (error) {
          await rm(path, { force: true });
          throw new ChatAttachmentError(`the file could not be stored: ${error instanceof Error ? error.message : String(error)}`);
        }
        const shown = safeFileName(name);
        const type = mediaTypeOf(shown);
        const timer = this.clock.setTimeout(() => this.drop(id), this.ttlMs);
        unref(timer);
        const held: Held = { id, chat, name: shown, type, size, picture: isPicture(type), path, timer };
        // Held and released in one step, so the room is never counted twice or not at all.
        this.held.set(id, held);
        release();
        return publicUpload(held);
      },
    };
  }

  /** Deletes an upload; undefined when the chat holds none of that id. */
  async remove(chat: string, id: string): Promise<ChatUpload | undefined> {
    const found = this.held.get(id);
    if (found === undefined || found.chat !== chat) return undefined;
    this.drop(id);
    return publicUpload(found);
  }

  /**
   * Takes the named uploads out of the waiting set for a message. Each is
   * checked first, so one that is missing takes none. `place` moves a file
   * where the message keeps it.
   */
  async take(
    chat: string,
    ids: readonly string[],
    place: (upload: ChatUpload, from: string, index: number) => Promise<void>,
    firstIndex: number,
  ): Promise<readonly ChatUpload[]> {
    const found: Held[] = [];
    for (const id of ids) {
      const item = this.held.get(id);
      if (item === undefined || item.chat !== chat) throw new ChatInputError("a file of the message is no longer there");
      if (found.some((other) => other.id === id)) throw new ChatInputError("a file may be named once in a message");
      found.push(item);
    }
    if (found.length > MAX_UPLOADS) throw new ChatInputError(`a message may carry at most ${MAX_UPLOADS} files`);
    if (found.reduce((sum, item) => sum + item.size, 0) > MAX_UPLOADS_TOTAL_BYTES) {
      throw new ChatInputError("the files of a message may add up to at most 100 MB");
    }
    // Claimed before anything is awaited: a second message naming one of them finds it gone.
    for (const item of found) {
      this.clock.clearTimeout(item.timer);
      this.held.delete(item.id);
    }
    try {
      for (const [index, item] of found.entries()) await place(publicUpload(item), item.path, firstIndex + index);
    } catch (error) {
      await Promise.all(found.map((item) => rm(item.path, { force: true })));
      throw error;
    }
    return found.map(publicUpload);
  }

  /** Whether an upload's file is still on disk; for a test. */
  async onDisk(id: string): Promise<boolean> {
    const found = this.held.get(id);
    if (found === undefined) return false;
    return await stat(found.path).then(
      () => true,
      () => false,
    );
  }

  /** Forgets an upload and deletes its file at once, so nothing is left to wait for. */
  private drop(id: string): void {
    const found = this.held.get(id);
    if (found === undefined) return;
    this.held.delete(id);
    this.clock.clearTimeout(found.timer);
    rmSync(found.path, { force: true });
  }
}

/** Moves an upload's file to where its message keeps it. */
export async function moveUpload(from: string, target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  await rename(from, target);
}
