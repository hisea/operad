import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { run, type Runner } from "./run";

/** Where a server's token lives, by the server's address. Tests pass a fake. */
export interface SecretStore {
  get(account: string): Promise<string | undefined>;
  set(account: string, secret: string): Promise<void>;
  delete(account: string): Promise<void>;
}

/** The keychain service the old app kept its tokens under; this app keeps them there too. */
export const KEYCHAIN_SERVICE = "io.operad.desktop";

/** `security` exits with 44 when the item is not in the keychain. */
const NOT_FOUND = 44;

/** A word for `security -i`'s command line: double-quoted, `\` and `"` escaped. */
function quoted(value: string): string {
  return `"${value.replace(/[\\"]/g, "\\$&")}"`;
}

/**
 * The login keychain, through the `security` command (copied from the old
 * app): `find-generic-password -w` reads, and `add-generic-password -U` and
 * `delete-generic-password` write. The write goes in on stdin of
 * `security -i`, so the token is never in the process's arguments. An error
 * never carries `security`'s own output, which could hold a token.
 */
export function securityKeychain(runner: Runner = run, service: string = KEYCHAIN_SERVICE): SecretStore {
  return {
    async get(account) {
      const result = await runner(["security", "find-generic-password", "-s", service, "-a", account, "-w"]);
      if (result.code === NOT_FOUND) return undefined;
      if (result.code !== 0) throw new Error(`the keychain could not be read (security exited with ${result.code})`);
      return result.stdout.replace(/\r?\n$/, "");
    },
    async set(account, secret) {
      const line = `add-generic-password -U -s ${quoted(service)} -a ${quoted(account)} -w ${quoted(secret)}\n`;
      const result = await runner(["security", "-i"], { input: line });
      if (result.code !== 0) throw new Error(`the keychain could not be written (security exited with ${result.code})`);
    },
    async delete(account) {
      const result = await runner(["security", "delete-generic-password", "-s", service, "-a", account]);
      if (result.code !== 0 && result.code !== NOT_FOUND) throw new Error(`the keychain item could not be removed (security exited with ${result.code})`);
    },
  };
}

/**
 * A JSON file of tokens, for a system with no `security` command (Windows).
 * The old app was macOS only and has no such store.
 *
 * On Windows the file's privacy relies only on the ACL of the folder it is in:
 * `%APPDATA%` is the person's own profile, which Windows gives to the person,
 * SYSTEM and the administrators. Windows ignores the POSIX mode below, and
 * nothing here sets an ACL of its own. Elsewhere the file is made 0600, and an
 * existing file is set to 0600 before a token is written into it.
 */
export function fileSecrets(path: string): SecretStore {
  const read = (): Record<string, string> => {
    try {
      const value: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (typeof value !== "object" || value === null) return {};
      return Object.fromEntries(
        Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
    } catch {
      return {};
    }
  };
  const write = (value: Record<string, string>): void => {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path)) chmodSync(path, 0o600);
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  };
  return {
    get: async (account) => read()[account],
    set: async (account, secret) => write({ ...read(), [account]: secret }),
    delete: async (account) => {
      const next = read();
      delete next[account];
      write(next);
    },
  };
}

/** The keychain on macOS, the settings folder's `tokens.json` elsewhere. */
export function platformSecrets(folder: string, platform: NodeJS.Platform = process.platform): SecretStore {
  return platform === "darwin" ? securityKeychain() : fileSecrets(join(folder, "tokens.json"));
}
