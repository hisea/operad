/**
 * The files of operad's home that no session may change, whoever starts it: the
 * list of bots and the secrets of their tool servers. This is the one place that
 * names them; a bot's session, a project's task or review and a project's own
 * chat all take their rule from here. What each agent can enforce is in
 * `docs/bots-protected-files.md`.
 */

import type { AccessProfile } from "../agents/index.ts";
import { mcpSecretsPath } from "./mcp-secrets.ts";
import { botsSettingsPath } from "./settings.ts";

export interface ProtectedHomeFiles {
  /** Files no session writes: they are in `denyPaths`, so a read is refused too unless the file is in `readable`. */
  readonly deny: readonly string[];
  /** Of those, the files a session that is not a bot's may still read. */
  readonly readable: readonly string[];
}

/** The protected files of a home: the secrets are never read; the list of bots is read by every session but a bot's. */
export function protectedHomeFiles(home: string): ProtectedHomeFiles {
  const bots = botsSettingsPath(home);
  return { deny: [bots, mcpSecretsPath(home)], readable: [bots] };
}

function joined(first: readonly string[] | undefined, extra: readonly string[]): string[] {
  return [...new Set([...(first ?? []), ...extra])];
}

/**
 * The profile of a session that is not a bot's with the protected files of the
 * home added: both are denied to a write and the secrets to a read. A session
 * with no home to name has nothing to add. Nothing the profile denies is let go.
 */
export function withHomeFilesProtected<T extends AccessProfile>(profile: T, home: string | undefined): T {
  if (home === undefined) return profile;
  const files = protectedHomeFiles(home);
  return {
    ...profile,
    denyPaths: joined(profile.denyPaths, files.deny),
    readPaths: joined(profile.readPaths, files.readable),
  };
}
