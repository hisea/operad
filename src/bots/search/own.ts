/**
 * What a bot may search and read: its own past chats and its own notes
 * (`memory/`), never another bot's chat or folder, and not the shared wiki.
 * The owner of a document is the bot's own folder (`Bot.ownFolder`), not the
 * shared folder every bot works in; a request names the asking bot's own
 * folder and nothing a bot gives can change it.
 */

import type { Store } from "../../store/index.ts";
import type { Bot } from "../bots.ts";
import { MemorySearch, untrustedFields } from "./service.ts";
import { SearchError, type SearchScope } from "./types.ts";

/** The scopes a bot reaches: its chats and its notes. */
export const OWN_SCOPES: readonly SearchScope[] = ["chats", "memory"];

/** Most characters one read gives back; it says where to go on. */
const READ_CHARS = 20_000;

export interface OwnHit {
  readonly id: string;
  readonly scope: SearchScope;
  readonly title: string;
  readonly path?: string | undefined;
  readonly lines: string;
  readonly snippet: string;
  readonly message?: string | undefined;
  /** The note says it came from untrusted content. */
  readonly untrusted?: true | undefined;
}

export interface OwnRead {
  readonly id: string;
  readonly scope: SearchScope;
  readonly title: string;
  readonly path?: string | undefined;
  readonly from: number;
  readonly to: number;
  readonly total: number;
  readonly text: string;
  /** Where the next read starts, when this one was cut. */
  readonly next?: number | undefined;
  readonly untrusted?: true | undefined;
}

/** One search index shared by the bots, refreshed one at a time. */
export class OwnSearch {
  private refreshing: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly search: MemorySearch,
    private readonly store: Store,
  ) {}

  private refreshed(): Promise<unknown> {
    const next = this.refreshing.then(
      () => this.search.refresh(this.store),
      () => this.search.refresh(this.store),
    );
    this.refreshing = next.catch(() => undefined);
    return next;
  }

  /** Searches the bot's own chats and notes. */
  async find(
    bot: Bot,
    input: { readonly text: string; readonly scope?: SearchScope | undefined; readonly limit?: number | undefined },
  ): Promise<readonly OwnHit[]> {
    if (input.scope !== undefined && !OWN_SCOPES.includes(input.scope)) {
      throw new SearchError(`a bot searches its own chats and notes only, not "${input.scope}"`);
    }
    await this.refreshed();
    const result = this.search.search({
      text: input.text,
      owner: bot.ownFolder,
      scopes: input.scope === undefined ? OWN_SCOPES : [input.scope],
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    return result.hits.map((hit) => ({
        id: hit.id,
        scope: hit.scope,
        title: hit.title,
        ...(hit.path === undefined ? {} : { path: hit.path }),
        lines: `${hit.lineStart}-${hit.lineEnd}`,
        snippet: hit.snippet,
        ...(hit.message === undefined ? {} : { message: hit.message }),
        ...(untrustedFields(hit.fields) ? { untrusted: true as const } : {}),
      }));
  }

  /** Reads one result of the bot's own, or part of it. */
  read(bot: Bot, input: { readonly id: string; readonly from?: number | undefined; readonly to?: number | undefined }): OwnRead {
    const read = this.search.read({
      id: input.id,
      owner: bot.ownFolder,
      ...(input.from === undefined ? {} : { from: input.from }),
      ...(input.to === undefined ? {} : { to: input.to }),
    });
    const lines = read.text.length === 0 ? [] : read.text.split("\n");
    let kept = lines.length;
    let size = 0;
    for (const [index, line] of lines.entries()) {
      size += line.length + 1;
      if (size > READ_CHARS && index > 0) {
        kept = index;
        break;
      }
    }
    const cut = kept < lines.length;
    return {
      id: read.id,
      scope: read.scope,
      title: read.title,
      ...(read.path === undefined ? {} : { path: read.path }),
      from: read.lineStart,
      to: cut ? read.lineStart + kept - 1 : read.lineEnd,
      total: read.totalLines,
      text: cut ? lines.slice(0, kept).join("\n") : read.text,
      ...(cut ? { next: read.lineStart + kept } : {}),
      ...(untrustedFields(read.fields) ? { untrusted: true as const } : {}),
    };
  }
}
