// The two lines at the bottom of Settings (boards SettingsVersion*): the app's
// version and the server's, what a press copies, and the reading of the
// server's. Shared by the desktop and the phone.
import type { OperadClient } from "../api/operad-api";
import { Answers } from "./changes";
import { cleanName } from "./untrusted";

/** How long the check mark stands after a press. */
export const VERSIONS_COPIED_MS = 1_500;

/** The product's name, the same in every language. */
const APP_NAME = "operad";

export interface VersionLine {
  readonly name: string;
  readonly version: string;
}

export interface Versions {
  /** The version of the app's own bundle. */
  readonly app: string | null;
  /** The server in use, by the name the app shows for it; undefined while the app is not connected to one. */
  readonly server: { readonly name: string; readonly version: string | undefined } | undefined;
}

/** The lines shown: the app's, and the server's while it is connected and has said its version. A version nobody said leaves its line out. */
export function versionLines(versions: Versions): readonly VersionLine[] {
  const lines: VersionLine[] = [];
  if (versions.app !== null && versions.app !== "") lines.push({ name: APP_NAME, version: versions.app });
  const server = versions.server;
  if (server?.version !== undefined && server.version !== "") lines.push({ name: server.name, version: server.version });
  return lines;
}

/** What a press copies: every line shown, as one text. */
export function versionText(lines: readonly VersionLine[]): string {
  return lines.map((line) => `${line.name} ${line.version}`).join(", ");
}

/** The part of the client the reading uses. */
export type VersionClient = Pick<OperadClient, "readVersion">;

/** What the server in use says its version is. */
export class ServerVersion {
  private readonly answers = new Answers();

  constructor(private readonly onChange: (version: string | undefined) => void) {}

  /**
   * Forgets what was said and asks `client` again (another server, or the same
   * one after a reconnection). No client, a server that does not know the route
   * and a read that failed leave the version unknown; it never rejects.
   */
  async read(client: VersionClient | undefined): Promise<void> {
    this.answers.clear();
    this.onChange(undefined);
    if (client === undefined) return;
    const ticket = this.answers.ticket();
    try {
      const { version } = await client.readVersion();
      if (this.answers.accept(ticket)) this.onChange(version === undefined ? undefined : cleanName(version));
    } catch {
      // Not known until the next reading.
    }
  }
}
