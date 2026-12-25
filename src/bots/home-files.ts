/**
 * The files of operad's home that no session may change, whoever starts it: the
 * list of bots, the secrets of their tool servers and the archive. This is the
 * one place that names them; a bot's session, a project's task or review and a project's own
 * chat all take their rule from here. What each agent can enforce is in
 * `docs/bots-protected-files.md`.
 */

import { dirname } from "node:path";
import { match, type AccessProfile } from "../agents/index.ts";
import { mcpSecretsPath } from "./mcp-secrets.ts";
import { botsSettingsPath } from "./settings.ts";
import { archivePath } from "../platform/home.ts";

export interface ProtectedHomeFiles {
  /** Files no session writes: they are in `denyPaths`, so a read is refused too unless the file is in `readable`. */
  readonly deny: readonly string[];
  /** Of those, the files a session that is not a bot's may still read. */
  readonly readable: readonly string[];
}

/**
 * The protected files of a home: the secrets and the archive (old copies of the
 * store) are never read; the list of bots is read by every session but a bot's.
 */
export function protectedHomeFiles(home: string): ProtectedHomeFiles {
  const bots = botsSettingsPath(home);
  return { deny: [bots, mcpSecretsPath(home), archivePath(home)], readable: [bots] };
}

// Whether the profile already refuses a read of the file: a rule of the project, a folder above it, a pattern.
function readDenied(profile: AccessProfile, file: string): boolean {
  const verdict = match(profile, { tool: "read", input: { path: file }, cwd: dirname(file) });
  return !verdict.allow && verdict.ask !== true;
}

function joined(first: readonly string[] | undefined, extra: readonly string[]): string[] {
  return [...new Set([...(first ?? []), ...extra])];
}

/**
 * The profile of a session that is not a bot's with the protected files of the
 * home added: all are denied to a write, the secrets and the archive to a read. A session
 * with no home to name has nothing to add. Nothing the profile denies is let go: a file the profile
 * already refuses to read is not put in `readPaths`, which would let a read through its deny.
 */
export function withHomeFilesProtected<T extends AccessProfile>(profile: T, home: string | undefined): T {
  if (home === undefined) return profile;
  const files = protectedHomeFiles(home);
  return {
    ...profile,
    denyPaths: joined(profile.denyPaths, files.deny),
    readPaths: joined(
      profile.readPaths,
      files.readable.filter((file) => !readDenied(profile, file)),
    ),
  };
}
