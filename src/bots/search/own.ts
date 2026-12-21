/**
 * What a bot may search and read: its own past chats, its own notes
 * (`memory/`) and the shared knowledge base (the wiki), never another bot's
 * chat or folder.
 * The owner of a document is the bot's own folder (`Bot.ownFolder`), not the
 * shared folder every bot works in; a request names the asking bot's own
 * folder and nothing a bot gives can change it.
 */

import type { Store } from "../../store/index.ts";
import type { Bot } from "../bots.ts";
import { MemorySearch, untrustedFields } from "./service.ts";
import { SearchError, type Backlink, type NoteLinkInfo, type SearchHit, type SearchScope } from "./types.ts";

/** The scopes a bot reaches: its chats, its notes and the shared knowledge base. */
export const OWN_SCOPES: readonly SearchScope[] = ["chats", "memory", "wiki"];

/** Most links, and most backlinks, one read lists. */
const READ_LINKS = 50;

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
  /** The links the note writes; `id` is absent when there is no such note. */
  readonly links: readonly { readonly target: string; readonly heading?: string | undefined; readonly id?: string | undefined }[];
  /** The notes that link to this one. */
  readonly backlinks: readonly {
    readonly id: string;
    readonly title: string;
    readonly line: number;
    readonly excerpt: string;
    readonly untrusted?: true | undefined;
  }[];
  readonly untrusted?: true | undefined;
}

/** One search index shared by the bots, refreshed one at a time. */
export class OwnSearch {
  private refreshing: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly search: MemorySearch,
    private readonly store: Store,
  ) {}

  /** Brings the index up to date, one refresh at a time; `find` does it itself, a caller of `read` first. */
  refreshed(): Promise<unknown> {
    const next = this.refreshing.then(
      () => this.search.refresh(this.store),
      () => this.search.refresh(this.store),
    );
    this.refreshing = next.catch(() => undefined);
    return next;
  }

  /** Searches the bot's own chats and notes, and the knowledge base. */
  async find(
    bot: Bot,
    input: { readonly text: string; readonly scope?: SearchScope | undefined; readonly limit?: number | undefined },
  ): Promise<readonly OwnHit[]> {
    if (input.scope !== undefined && !OWN_SCOPES.includes(input.scope)) {
      throw new SearchError(`a bot searches its own chats and notes and the wiki only, not "${input.scope}"`);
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

  /** Searches the text of the knowledge base, for a person: the index brought up to date first. */
  async findInWiki(text: string, limit?: number): Promise<readonly SearchHit[]> {
    await this.refreshed();
    return this.search.search({ text, scopes: ["wiki"], ...(limit === undefined ? {} : { limit }) }).hits;
  }

  /** The links a note of the knowledge base writes and the notes that link to it, the index brought up to date first. */
  async wikiLinks(path: string): Promise<{ readonly links: readonly NoteLinkInfo[]; readonly backlinks: readonly Backlink[] }> {
    await this.refreshed();
    const id = `wiki:${path}`;
    return { links: this.search.linksFrom(id), backlinks: this.search.readBacklinks(id) };
  }

  /** Reads one result of the bot's own or of the knowledge base, or part of it, with its links and backlinks. */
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
      links: this.search.linksFrom(read.id).slice(0, READ_LINKS).map((link) => ({
        target: link.target,
        ...(link.heading === undefined ? {} : { heading: link.heading }),
        ...(link.to === undefined ? {} : { id: link.to }),
      })),
      backlinks: read.backlinks.slice(0, READ_LINKS).map((back) => ({
        id: back.id,
        title: back.title,
        line: back.line,
        excerpt: back.excerpt,
        ...(back.untrusted ? { untrusted: true as const } : {}),
      })),
      ...(untrustedFields(read.fields) ? { untrusted: true as const } : {}),
    };
  }
}
