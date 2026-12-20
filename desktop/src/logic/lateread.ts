// A choice read from the file when the app opens must not overwrite one the person made while the read was
// still on its way: the guard counts the changes, and a read that began before a change is not applied.

export interface LateGuard {
  /** The person changed the value: a read still on its way is older than this and will not be applied. */
  changed(): void;
  /** Reads, and applies the value only if nothing changed meanwhile; says whether it was applied. */
  read<T>(read: () => Promise<T>, apply: (value: T) => void): Promise<boolean>;
}

export function lateGuard(): LateGuard {
  let version = 0;
  return {
    changed() {
      version += 1;
    },
    async read(read, apply) {
      const began = version;
      const value = await read();
      if (version !== began) return false;
      apply(value);
      return true;
    },
  };
}
