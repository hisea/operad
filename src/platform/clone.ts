/**
 * A folder cloned on APFS: clonefile(2) makes the whole tree in one call that
 * shares its blocks with the source, keeping links as links and the files'
 * attributes. `bun:ffi` reaches it; no package is added.
 */

import { dlopen, FFIType } from "bun:ffi";

/**
 * Clones the folder at `from` to `to`, which must not exist. False where it
 * cannot be done (another system, another volume, a volume without clones);
 * what is then at `to` is the caller's to remove.
 */
export function cloneTree(from: string, to: string): boolean {
  if (process.platform !== "darwin") return false;
  try {
    const { symbols, close } = dlopen("libc.dylib", {
      clonefile: { args: [FFIType.cstring, FFIType.cstring, FFIType.u32], returns: FFIType.i32 },
    });
    try {
      return symbols.clonefile(Buffer.from(`${from}\0`), Buffer.from(`${to}\0`), 0) === 0;
    } finally {
      close();
    }
  } catch {
    return false;
  }
}
