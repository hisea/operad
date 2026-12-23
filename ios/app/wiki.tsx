// Reading the wiki on the phone (boards Wiki, WikiFolder, WikiNote, WikiLinks,
// WikiSearch, WikiMissing), opened from the book button of the Bots page. A page
// each, on the shell's stack: the first page with the search field and the top
// folder, a folder, a note with its [[links]] and "Linked from", and the page of
// a note nobody wrote. The field finds a note by its name and searches the text.
// Reading only. The logic is the desktop's (desktop/src/logic/wiki.ts) and
// ./phonewiki.ts; every request is the generated client's.
import { cleanup, computed, effect, List, network, openUrl, Scroll, signal, Text, token, untracked, View } from "nsh";
import { Button as BaseButton, Input, TextView } from "nsh/base";
import type { TextViewCodeBlock } from "nsh/base";
import type { JSX } from "nsh/types";
import { OperadApiError, type OperadClient, type WikiNote } from "../../desktop/src/api/operad-api";
import { messageOf } from "../../desktop/src/logic/host";
import { markedRuns } from "../../desktop/src/logic/fuzzy";
import { httpsLink } from "../../desktop/src/logic/links";
import { folderAt, folderEntries, searchRows, withoutImages, type FolderEntry, type SearchRow, type WikiPlace } from "../../desktop/src/logic/phonewiki";
import { backlinkName, bodyWithoutTitle, folderLine, markedParts, WIKILINK_EXTENSION, WikiLinks, wikiTree } from "../../desktop/src/logic/wiki";
import { WORDS } from "../../desktop/src/logic/words";
import { codeStyle, headingStyle, readStyle } from "../../desktop/app/typeface";
import { clock, type Connection } from "./connection";
import { Feed } from "./feed";
import type { Opened } from "./inbox";
import { ActionButton, Glyph, NavBar, ReconnectingLine, RoundButton } from "./ui";

interface PageProps {
  readonly connection: Connection;
  readonly opened: Opened;
  /** Whether the page is the one in view: it reads again each time it comes back. */
  readonly active: () => boolean;
  readonly onBack: () => void;
  readonly onOpen: (opened: Opened) => void;
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A page of the wiki over `from`, whose title is the next page's way back. */
export function wikiOpened(place: WikiPlace, title: string, from: string): Opened {
  return { chat: "", title, from, wiki: place };
}

const noteName = (path: string): string => path.split("/").pop()?.replace(/\.(?:md|markdown)$/iu, "") ?? path;

/** Reads the list of notes when the page is first shown and each time it comes back into view. */
function readNotes(props: PageProps): void {
  effect(() => {
    if (!props.active()) return;
    const release = props.connection.holdWikiView();
    queueMicrotask(() => props.connection.wikiNotes.reload());
    return release;
  });
}

/** The way back, the name of what is shown in the middle, and what stands at the right; "Reconnecting…" under them. */
function Bar(props: PageProps & { readonly name?: string; readonly right?: JSX.Element }) {
  return (
    <View class="shrink-0">
      <NavBar
        back={props.opened.from ?? WORDS.wiki}
        onBack={props.onBack}
        title={
          props.name === undefined
            ? undefined
            : () => (
                <Text testID="wiki-name" role="header" class="min-w-0 shrink text-base font-semibold text-ink line-clamp-1">
                  {props.name}
                </Text>
              )
        }
        right={props.right}
      />
      {() => (props.connection.waiting() || !props.connection.live() || !network().online ? <ReconnectingLine text={WORDS.reconnecting} /> : null)}
    </View>
  );
}

function BigTitle(props: { readonly text: string }) {
  return (
    <Text testID="page-title" role="header" class="shrink-0 px-5 pt-1 pb-[10px] text-(length:--size-title) leading-[34px] font-semibold tracking-[-0.018em] text-ink line-clamp-2">
      {props.text}
    </Text>
  );
}

/** A heading and a line in the middle of the page: no such note, or no note at all. */
function Centered(props: { readonly heading: string; readonly line: string | undefined; readonly testID: string }) {
  return (
    <View testID={props.testID} class="min-h-0 flex-1 items-center justify-center gap-[6px] px-8">
      <Text role="header" class="text-center text-base leading-6 font-semibold text-ink">
        {props.heading}
      </Text>
      {props.line === undefined ? null : <Text class="text-center text-sm leading-5 text-mid">{props.line}</Text>}
    </View>
  );
}

/** Why a read failed, and the button that reads again. `padded` is off where the list around it has the margin already. */
function Failed(props: { readonly text: string; readonly onRetry: () => void; readonly padded?: boolean }) {
  return (
    <View testID="wiki-failed" class={`shrink-0 items-start gap-2 py-2 ${props.padded === false ? "" : "px-5"}`}>
      <Text role="alert" class="text-sm leading-5 text-err">
        {props.text}
      </Text>
      <ActionButton label={WORDS.tryAgain} kind="fill" compact testID="retry-wiki" onPress={props.onRetry} />
    </View>
  );
}

/** While the first read of the notes has no answer yet, the same line the other pages show. */
function NotesLoading(props: { readonly connection: Connection }) {
  return (
    <>
      {() => {
        const c = props.connection;
        if (c.wikiNotes.value() !== undefined || c.wikiNotes.failure() !== undefined) return null;
        if (c.waiting() || !c.live() || !network().online) return null;
        return <ReconnectingLine text={WORDS.reconnecting} />;
      }}
    </>
  );
}

/** Why the list of notes was not read, also above an older list that is still shown. */
function NotesFailed(props: { readonly connection: Connection }) {
  return (
    <>
      {() => {
        const failure = props.connection.wikiNotes.failure();
        return failure === undefined ? null : <Failed text={failure} onRetry={() => props.connection.wikiNotes.reload()} />;
      }}
    </>
  );
}

/** A folder or a note in a list: 52 tall, a folder in semibold with its count and a chevron. */
function EntryRow(props: { readonly entry: FolderEntry; readonly last: boolean; readonly onPress: () => void }) {
  const { entry } = props;
  const folder = entry.kind === "folder";
  return (
    <BaseButton
      testID={`${entry.kind}:${entry.path}`}
      accessibilityLabel={entry.name}
      onPress={props.onPress}
      class={`min-h-[52px] w-full flex-row items-center gap-3 py-2 focus-visible:ring-2 focus-visible:ring-now ${props.last ? "" : "border-b border-ink/9"}`}
    >
      <Text class={`min-w-0 flex-1 text-base leading-[22px] text-ink line-clamp-1 ${folder ? "font-semibold" : ""}`}>{entry.name}</Text>
      {entry.kind === "folder" ? <Text testID={`count:${entry.path}`} class="text-sm tabular-nums text-weak">{String(entry.count)}</Text> : null}
      {folder ? <Glyph name="right" color={token("weak")} /> : null}
    </BaseButton>
  );
}

/** The rows of one folder, made only near the screen: a folder may hold hundreds of notes. */
function FolderList(props: PageProps & { readonly entries: () => readonly FolderEntry[] }) {
  const title = props.opened.title;
  const open = (entry: FolderEntry): void => {
    const place: WikiPlace = entry.kind === "folder" ? { at: "folder", path: entry.path } : { at: "note", path: entry.path };
    props.onOpen(wikiOpened(place, entry.name, title));
  };
  return (
    <List testID="wiki-list" class="min-h-0 flex-1" contentClass="px-5 pb-6" each={props.entries()} keyExtractor={(entry) => `${entry.kind}:${entry.path}`}>
      {(entry, index) => (
        <View class="w-full">{() => <EntryRow entry={entry()} last={index() === props.entries().length - 1} onPress={() => open(entry())} />}</View>
      )}
    </List>
  );
}

/** One note found: its name with what matched marked, the piece of its text, and its folders. */
function FoundRow(props: { readonly row: SearchRow; readonly query: string; readonly last: boolean; readonly onPress: () => void }) {
  const { row } = props;
  const folders = folderLine(row.path);
  return (
    <BaseButton
      testID={`found:${row.path}`}
      accessibilityLabel={row.name}
      onPress={props.onPress}
      class={`min-h-[52px] w-full justify-center py-[11px] focus-visible:ring-2 focus-visible:ring-now ${props.last ? "" : "border-b border-ink/9"}`}
    >
      <Text testID={`found-name:${row.path}`} class="text-base leading-[22px] font-semibold text-ink line-clamp-1">
        {markedRuns(row.name, row.marks, "codeUnit").map((part) => (part.marked ? <Text class="text-now">{part.text}</Text> : part.text))}
      </Text>
      {row.snippet === undefined ? null : (
        <Text testID={`found-text:${row.path}`} class="text-sm leading-5 text-mid line-clamp-2">
          {markedParts(row.snippet, props.query).map((part) => (part.marked ? <Text class="bg-now/18">{part.text}</Text> : part.text))}
        </Text>
      )}
      {folders === "" ? null : <Text class="mt-[2px] text-sm leading-[18px] text-weak line-clamp-1">{folders}</Text>}
    </BaseButton>
  );
}

type Search =
  /** `refused`: why one of the two reads of a search did not answer; the rows are what the other found. */
  { readonly query: string; readonly rows: readonly SearchRow[]; readonly refused: string | undefined };

/** The wiki's first page (board Wiki), and the same while searching (board WikiSearch). */
function Home(props: PageProps & { readonly client: () => OperadClient | undefined }) {
  const notes = computed(() => props.connection.wikiNotes.value()?.notes, { equals: sameJson });
  const entries = computed(() => folderEntries(wikiTree(notes() ?? [])));
  const empty = computed(() => notes()?.length === 0);
  const query = signal("");
  const search = signal<Search | undefined>(undefined);
  const searching = computed(() => query().trim() !== "");
  let asked = 0;
  readNotes(props);

  const ask = (text: string): void => {
    query.set(text);
    const ticket = (asked += 1);
    const words = text.trim();
    if (words === "") {
      search.set(undefined);
      return;
    }
    const client = props.client();
    if (client === undefined) {
      search.set(undefined);
      return;
    }
    // Each on its own: a server that cannot search the text still finds notes by name.
    void Promise.allSettled([client.findWikiNotes({ q: words }), client.searchWiki({ q: words })]).then(([found, hits]) => {
      if (ticket !== asked) return;
      const rows = searchRows(found.status === "fulfilled" ? found.value.notes : [], hits.status === "fulfilled" ? hits.value.notes : []);
      const failed = [found, hits].find((one) => one.status === "rejected");
      search.set({ query: words, rows, refused: failed === undefined ? undefined : messageOf(failed.reason) });
    });
  };
  const open = (row: SearchRow): void => props.onOpen(wikiOpened({ at: "note", path: row.path }, row.name, props.opened.title));

  const results = (): JSX.Element => (
    <Scroll testID="wiki-results" class="min-h-0 flex-1" contentClass="px-5 pb-6">
      {() => {
        const now = search();
        if (now === undefined) return null;
        if (now.rows.length === 0 && now.refused === undefined) return <Text testID="wiki-nothing" class="text-base leading-6 text-mid">{WORDS.empty}</Text>;
        return (
          <View>
            {now.rows.map((row, at) => <FoundRow row={row} query={now.query} last={at === now.rows.length - 1} onPress={() => open(row)} />)}
            {now.refused === undefined ? null : <Failed text={now.refused} padded={false} onRetry={() => ask(untracked(query))} />}
          </View>
        );
      }}
    </Scroll>
  );

  return (
    <View testID="wiki" class="flex-1 bg-sheet">
      <Bar {...props} />
      {() =>
        empty() ? (
          <View class="min-h-0 flex-1">
            <NotesFailed connection={props.connection} />
            <Centered testID="wiki-empty" heading={WORDS.wikiEmpty} line={WORDS.wikiEmptyLine} />
          </View>
        ) : (
          <View class="min-h-0 flex-1">
            <BigTitle text={WORDS.wiki} />
            <View class="mx-5 mb-[6px] min-h-11 shrink-0 flex-row items-center gap-2 rounded-full bg-well px-[14px] focus-within:ring-2 focus-within:ring-now">
              <Glyph name="search" color={token("weak")} />
              <View class="min-w-0 flex-1">
                <Input
                  testID="wiki-search"
                  accessibilityLabel={WORDS.searchTheWiki}
                  placeholder={WORDS.searchTheWiki}
                  autoFocus={props.opened.wiki?.at === "home" && props.opened.wiki.typing === true}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={query()}
                  onChange={({ value }) => ask(value)}
                  class="text-base text-ink placeholder:text-weak"
                />
              </View>
            </View>
            <NotesLoading connection={props.connection} />
            <NotesFailed connection={props.connection} />
            {() => (searching() ? untracked(results) : <FolderList {...props} entries={entries} />)}
          </View>
        )
      }
    </View>
  );
}

/** A folder gone into (board WikiFolder). */
function Folder(props: PageProps & { readonly path: string }) {
  const entries = computed((): readonly FolderEntry[] => {
    const folder = folderAt(wikiTree(props.connection.wikiNotes.value()?.notes ?? []), props.path);
    return folder === undefined ? [] : folderEntries(folder);
  });
  readNotes(props);
  return (
    <View testID="wiki-folder" class="flex-1 bg-sheet">
      <Bar {...props} />
      <BigTitle text={props.opened.title} />
      <NotesLoading connection={props.connection} />
      <NotesFailed connection={props.connection} />
      {() => (props.connection.wikiNotes.value() !== undefined && entries().length === 0 ? <Text class="mx-5 text-base leading-6 text-mid">{WORDS.empty}</Text> : null)}
      <FolderList {...props} entries={entries} />
    </View>
  );
}

const READ = "font-(family-name:--font-read) text-base leading-6 text-ink";

/** A code block, a diagram's source too: 12px mono on `well`, scrolling sideways. */
function Code(props: { readonly block: TextViewCodeBlock }) {
  return (
    <View testID="code-block" class="rounded-(--radius-16) bg-well px-[14px] py-3">
      <TextView
        document={{ blocks: [{ type: "codeBlock", ...props.block }] }}
        classes={{ codeBlock: "border-0 bg-transparent p-0 font-mono text-xs leading-5 text-ink" }}
        styles={{ codeBlock: codeStyle() }}
      />
    </View>
  );
}

/** The note's title and text, and the notes that link to it (boards WikiNote, WikiLinks). */
function NoteBody(props: PageProps & { readonly note: WikiNote }) {
  const { note } = props;
  const links = new WikiLinks(note.links);
  const parsed = TextView.parse(bodyWithoutTitle(note.text, note.title), null, [{ ...WIKILINK_EXTENSION }]);
  const document = links.linked(withoutImages(parsed, WIKILINK_EXTENSION.name), token("weak"));
  const follow = (url: string): void => {
    const target = links.pressed(url);
    if (target === undefined) {
      const https = httpsLink(url);
      if (https !== undefined) void openUrl(https);
    } else if (target.kind === "missing") {
      props.onOpen(wikiOpened({ at: "missing", name: target.name, from: note.name }, target.name, note.name));
    } else if (target.path !== note.path) {
      props.onOpen(wikiOpened({ at: "note", path: target.path }, noteName(target.path), note.name));
    }
  };
  return (
    <View class="gap-4">
      <Text
        testID="note-title"
        role="header"
        style={readStyle()}
        class="font-(family-name:--font-read) text-[23px] leading-[29px] font-semibold tracking-[-0.015em] text-ink"
      >
        {note.title}
      </Text>
      <TextView
        testID="note-text"
        document={document}
        links="report"
        selectable
        onLinkPress={({ url }) => follow(url)}
        classes={{
          root: READ,
          paragraph: READ,
          heading: "font-(family-name:--font-read) text-[17px] leading-6 font-semibold text-ink",
          blockquote: "border-l-2 border-faint pl-[14px] text-mid",
          link: "text-now underline",
          code: "font-mono text-sm",
          table: "overflow-hidden rounded-(--radius-16) border border-edge",
          tableGrid: "-mb-px border-0",
          tableHead: "bg-transparent",
          tableCell: "border-r-0 px-3 py-[9px] text-sm leading-5",
          tableHeaderCell: "bg-transparent font-semibold text-mid",
        }}
        styles={{ root: readStyle(), paragraph: readStyle(), heading: headingStyle(), code: codeStyle() }}
        renderCodeBlock={(block) => <Code block={block} />}
      />
      {note.linkedFrom.length === 0 ? null : (
        <View testID="linked-from" class="border-t border-edge pt-[14px]">
          <View class="mb-[2px] flex-row items-baseline gap-2">
            <Text role="header" class="text-sm leading-5 font-semibold text-mid">
              {WORDS.linkedFrom}
            </Text>
            <Text testID="linked-count" class="text-sm leading-5 tabular-nums text-weak">
              {String(note.linkedFrom.length)}
            </Text>
          </View>
          {note.linkedFrom.map((entry, at) => (
            <BaseButton
              testID={`linked:${entry.path}`}
              onPress={() => props.onOpen(wikiOpened({ at: "note", path: entry.path }, entry.name, note.name))}
              class={`min-h-[52px] w-full justify-center py-2 focus-visible:ring-2 focus-visible:ring-now ${at === note.linkedFrom.length - 1 ? "" : "border-b border-ink/9"}`}
            >
              <Text class="text-base leading-[22px] font-semibold text-ink line-clamp-1">{backlinkName(entry, props.connection.wikiNotes.value()?.notes ?? [])}</Text>
              <Text class="text-sm leading-[18px] text-mid line-clamp-1">{entry.excerpt}</Text>
            </BaseButton>
          ))}
        </View>
      )}
    </View>
  );
}

/** The page of one note. */
function Note(props: PageProps & { readonly client: () => OperadClient | undefined; readonly path: string }) {
  const name = noteName(props.path);
  /** The server has no note at this path (any more). */
  const gone = signal(false);
  const feed = new Feed<WikiNote>(
    () => {
      const client = props.client();
      return client?.readWikiNote({ path: props.path }).then(
        (note) => {
          gone.set(false);
          return note;
        },
        (error: unknown) => {
          if (error instanceof OperadApiError && error.status === 404) gone.set(true);
          throw error;
        },
      );
    },
    () => props.connection.client(),
    (change) => change.reconnected,
    props.connection.changes,
    clock,
  );
  cleanup(() => feed.dispose());
  // A bot may have written the note, or one that links here, while another page was read.
  effect(() => {
    if (!props.active()) return;
    queueMicrotask(() => feed.reload());
  });
  readNotes(props);
  const note = computed(() => (gone() ? undefined : feed.value()), { equals: sameJson });
  return (
    <View testID="wiki-note" class="flex-1 bg-sheet">
      <Bar
        {...props}
        name={name}
        right={
          <RoundButton
            testID="wiki-note-search"
            icon="search"
            label={WORDS.searchTheWiki}
            color={token("mid")}
            onPress={() => props.onOpen(wikiOpened({ at: "home", typing: true }, WORDS.wiki, name))}
          />
        }
      />
      {() => (gone() ? <Centered testID="wiki-gone" heading={WORDS.noNoteNamed(name)} line={undefined} /> : null)}
      {() => {
        if (gone() || feed.value() !== undefined || feed.failure() !== undefined) return null;
        if (props.connection.waiting() || !props.connection.live() || !network().online) return null;
        return <ReconnectingLine text={WORDS.reconnecting} />;
      }}
      {() => {
        const failure = feed.failure();
        return failure === undefined || gone() ? null : <Failed text={failure} onRetry={() => feed.reload()} />;
      }}
      <Scroll testID="wiki-scroll" class={gone() ? "hidden" : "min-h-0 flex-1"} contentClass="px-5 pt-[6px] pb-10">
        {() => {
          const now = note();
          return now === undefined ? null : untracked(() => <NoteBody {...props} note={now} />);
        }}
      </Scroll>
    </View>
  );
}

/** A link's note that nobody wrote (board WikiMissing). */
function Missing(props: PageProps & { readonly name: string; readonly from: string }) {
  return (
    <View testID="wiki-missing" class="flex-1 bg-sheet">
      <Bar {...props} name={props.name} />
      <Centered testID="missing" heading={WORDS.noNoteNamed(props.name)} line={WORDS.linksToIt(props.from)} />
    </View>
  );
}

/** One page of the wiki, for the server in use. */
export function WikiPage(props: PageProps) {
  const place = props.opened.wiki ?? { at: "home" };
  const client = (): OperadClient | undefined => props.connection.client();
  return (
    <View class="flex-1">
      {() => {
        props.connection.client();
        return untracked(() => {
          if (place.at === "folder") return <Folder {...props} path={place.path} />;
          if (place.at === "note") return <Note {...props} client={client} path={place.path} />;
          if (place.at === "missing") return <Missing {...props} name={place.name} from={place.from} />;
          return <Home {...props} client={client} />;
        });
      }}
    </View>
  );
}
