/**
 * Paths under the home are stored relative to it, as `$OPERAD_HOME/…`, and
 * resolved against the current home when read, so a moved home keeps working.
 * A row written before this holds an absolute path, which is read by taking the
 * part after a folder named like the home.
 *
 * A skill that ships with the server is stored as `operad:skills/…`: the
 * server's folder is named by its version, so it is resolved against the folder
 * the server runs from now. A server from before reads the text as a folder that
 * is not there.
 */

import { existsSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { OWN_ROOT } from "./packaged.ts";

const MARK = "$OPERAD_HOME";

/** Under the server's own folder. No `$`: an older server must not take it for a variable. */
const SHIPPED_MARK = "operad:skills";

/** The default home's name, and the name it had before 2026-12-21. */
const DEFAULT_NAMES = [".operad", ".operad-next"];

/** What a project keeps in its own `.operad`, which is not a home. */
const PROJECT_OWN = new Set(["project.json", "dev.json", "brief"]);

/** The fields of stored JSON that hold a path, or a list of paths. */
const PATH_KEYS = new Set([
  "args",
  "askPaths",
  "command",
  "cwd",
  "denyPaths",
  "folder",
  "levelFile",
  "log",
  "ownFolder",
  "path",
  "readPaths",
  "sessionId",
  "skillPaths",
  "skills",
  "writePaths",
]);

/** Whether a field of stored JSON holds a path, so its row may differ from what is read. */
export const isPathField = (key: string): boolean => PATH_KEYS.has(key);

export interface HomePaths {
  /** A path as it is stored: relative to the home when it is the home or under it. */
  stored(path: string): string;
  /** A stored path as it is used now. */
  read(path: string): string;
  /** A JSON value with every path field as it is stored. */
  storedFields<T>(value: T): T;
  /** A JSON text of stored data, parsed, with every path field as it is used now. */
  parse(text: string): unknown;
}

function mapFields(value: unknown, map: (path: string) => string, holdsPath: boolean): unknown {
  if (typeof value === "string") return holdsPath ? map(value) : value;
  if (Array.isArray(value)) return value.map((item) => mapFields(item, map, holdsPath));
  if (typeof value !== "object" || value === null) return value;
  // An access grant names its path as `{ kind: "path", value }`.
  const grant = (value as Record<string, unknown>)["kind"] === "path";
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      mapFields(item, map, PATH_KEYS.has(key) || (grant && key === "value")),
    ]),
  );
}

export function homePaths(homeFolder: string, serverFolder: string = OWN_ROOT): HomePaths {
  const home = resolve(homeFolder);
  const shipped = join(serverFolder, "skills");
  const name = basename(home);
  const names = new Set(DEFAULT_NAMES.includes(name) ? DEFAULT_NAMES : [name]);
  // One look through a text for the mark and every name: rows are long, and most hold none of them.
  const mayHoldPath = new RegExp([MARK, SHIPPED_MARK, ...names].map((part) => part.replace(/[^A-Za-z0-9]/g, "\\$&")).join("|"));
  let real: string | undefined;

  /** The part of `path` below `root`, or undefined when it is not there. */
  const below = (root: string, path: string): string | undefined => {
    const rest = relative(root, path);
    return rest === ".." || rest.startsWith(`..${sep}`) || isAbsolute(rest) ? undefined : rest;
  };
  const belowHome = (path: string): string | undefined => {
    const direct = below(home, path);
    if (direct !== undefined) return direct;
    // A program may answer with the home's real path when the home is named through a link.
    try {
      real ??= realpathSync(home);
    } catch {
      return undefined;
    }
    return below(real, path);
  };

  const stored = (path: string): string => {
    if (!isAbsolute(path)) return path;
    const own = below(shipped, path);
    if (own !== undefined && own !== "") return `${SHIPPED_MARK}/${own.split(sep).join("/")}`;
    const rest = belowHome(path);
    if (rest === undefined) return path;
    return rest === "" ? MARK : `${MARK}/${rest.split(sep).join("/")}`;
  };

  const read = (path: string): string => {
    if (path.startsWith(`${SHIPPED_MARK}/`)) {
      const inside = join(shipped, path.slice(SHIPPED_MARK.length + 1));
      return below(shipped, inside) === undefined ? path : inside;
    }
    if (path === MARK) return home;
    if (path.startsWith(`${MARK}/`)) return join(home, path.slice(MARK.length + 1));
    if (!isAbsolute(path) || belowHome(path) !== undefined) return path;
    const parts = path.split(sep);
    const at = parts.findIndex((part, index) => index > 0 && names.has(part));
    if (at < 0) return path;
    const rest = parts.slice(at + 1);
    if (rest.includes("..")) return path;
    const moved = join(home, ...rest);
    // A home with a name of its own may share it with any folder, so there the
    // old path must be gone and the new one present.
    if (!name.startsWith(".")) return !existsSync(path) && existsSync(moved) ? moved : path;
    // A folder that holds project settings is a project's `.operad`, whatever is under it (its logs too).
    const own = parts.slice(0, at + 1);
    const project =
      PROJECT_OWN.has(rest[0] ?? "") || ["project.json", "dev.json"].some((file) => existsSync([...own, file].join(sep)));
    return project ? path : moved;
  };

  return {
    stored,
    read,
    storedFields: <T>(value: T): T => mapFields(value, stored, false) as T,
    parse: (text) => {
      const value: unknown = JSON.parse(text);
      if (!mayHoldPath.test(text)) return value;
      return mapFields(value, read, false);
    },
  };
}
