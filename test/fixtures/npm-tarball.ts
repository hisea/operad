/** A gzipped npm tarball of claude's SDK, for a local stand-in of the registry. */

import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { CLAUDE_SDK_PACKAGE, CLAUDE_SDK_VERSION } from "../../src/agents/claude/sdk-install.ts";

export interface TarEntry {
  readonly name: string;
  readonly data?: string | Uint8Array;
  readonly type?: "0" | "2" | "5";
  readonly linkname?: string;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((total, part) => total + part.length, 0);
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

export function tarHeader(entry: TarEntry, size: number): Uint8Array {
  const block = new Uint8Array(512);
  const encoder = new TextEncoder();
  const write = (text: string, offset: number, length: number): void => {
    block.set(encoder.encode(text).slice(0, length), offset);
  };
  write(entry.name, 0, 100);
  write("0000644\0", 100, 8);
  write("0000000\0", 108, 8);
  write("0000000\0", 116, 8);
  write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12);
  write("00000000000\0", 136, 12);
  write("        ", 148, 8);
  write(entry.type ?? "0", 156, 1);
  write(entry.linkname ?? "", 157, 100);
  write("ustar\0", 257, 6);
  write("00", 263, 2);
  let sum = 0;
  for (const byte of block) sum += byte;
  write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return block;
}

export function tarGz(entries: readonly TarEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const entry of entries) {
    const data =
      entry.data === undefined
        ? new Uint8Array(0)
        : typeof entry.data === "string"
          ? encoder.encode(entry.data)
          : entry.data;
    parts.push(tarHeader(entry, data.length));
    if (data.length > 0) {
      parts.push(data);
      const rest = (512 - (data.length % 512)) % 512;
      if (rest > 0) parts.push(new Uint8Array(rest));
    }
  }
  parts.push(new Uint8Array(1024));
  return gzipSync(concat(parts));
}

export function packageEntries(index = "export function query() { throw new Error('unused'); }\n"): TarEntry[] {
  return [
    { name: "package/", type: "5" },
    {
      name: "package/package.json",
      data: JSON.stringify({
        name: CLAUDE_SDK_PACKAGE,
        version: CLAUDE_SDK_VERSION,
        type: "module",
        exports: { ".": "./index.js" },
      }),
    },
    { name: "package/index.js", data: index },
  ];
}

export function integrityOf(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}
