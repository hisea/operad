// The Wiki page (boards Wiki, WikiDark, WikiPaper, WikiLinks, WikiFind,
// WikiSearch, WikiMissing, WikiEmpty): the knowledge base the bots write,
// read only. Beside the sheet, the list: "Wiki" with the count of notes, the
// field that searches the text, and the folder tree (a folder opens in place;
// a closed one shows its count). On the sheet, the note: its folders and name
// in the bar with Find a note, its title, its tags, its Markdown with its
// [[links]] (a link to a note nobody wrote is in `weak`), and "Linked from".
// ⌘P or the bar's button opens Find a note: a note by its name, ↵ opens it,
// ⇥ takes the words to the search of the text. A link to a missing note opens
// the missing-note page; an empty wiki says so. The logic is
// ../src/logic/wiki.ts; every request is the generated client's.
import { computed, effect, keymap, Scroll, signal, Text, token, untracked, View } from "nsh";
import { Button as BaseButton, Input, TextView } from "nsh/base";
import type { JSX } from "nsh/types";
import type { OperadClient, WikiEntry, WikiFoundNote, WikiHit, WikiNote } from "../src/api/operad-api";
import { OperadApiError } from "../src/api/operad-api";
import { messageOf } from "../src/logic/host";
import {
  backlinkName,
  bodyWithoutTitle,
  folderLine,
  foldersOf,
  markedName,
  markedParts,
  WIKILINK_EXTENSION,
  WikiLinks,
  wikiRows,
  wikiTree,
  type WikiRow,
  type WikiTarget,
} from "../src/logic/wiki";
import { WORDS } from "../src/logic/words";
import { FILL, popupPresence } from "./motion";
import { ListAndSheet, ListColumn, load, type Loaded } from "./pages";
import { shadow } from "./raised";
import { headingStyle, readStyle } from "./typeface";
import { Button, Column, Icon, IconButton, LoadFailed, Sheet, Toolbar } from "./ui";

/** What the sheet shows: a note, or the page of a note nobody wrote, with the note whose link led there. */
type Shown =
  | { readonly kind: "none" }
  | { readonly kind: "note"; readonly path: string }
  | { readonly kind: "missing"; readonly name: string; readonly from: { readonly path: string; readonly name: string } };

export function WikiPage(props: {
  readonly client: OperadClient;
  readonly sidebarClosed?: () => boolean;
  readonly saveListWidth?: (width: number) => void;
  readonly reset?: () => number;
}) {
  const { loaded, reload } = load(async () => (await props.client.listWikiNotes()).notes);
  const notes = computed((): readonly WikiEntry[] => {
    const now = loaded();
    return now.state === "loaded" ? now.value : [];
  });
  const tree = computed(() => wikiTree(notes()));
  const openFolders = signal<ReadonlySet<string>>(new Set());
  const shown = signal<Shown>({ kind: "none" });
  /** In a narrow window: the sheet is shown, not the list. */
  const opened = signal(false);
  const finding = signal(false);
  const query = signal("");
  const hits = signal<Loaded<readonly WikiHit[]> | undefined>(undefined);
  let asked = 0;

  const openNote = (path: string): void => {
    const folders = foldersOf(path);
    const now = untracked(openFolders);
    if (folders.some((folder) => !now.has(folder))) openFolders.set(new Set([...now, ...folders]));
    shown.set({ kind: "note", path });
    opened.set(true);
  };
  // Until the person opens one, the sheet shows the README at the top, else the first note.
  const current = computed((): Shown => {
    const now = shown();
    if (now.kind !== "none") return now;
    const list = notes();
    const first = list.find((note) => note.path.toLowerCase() === "readme.md") ?? list[0];
    return first === undefined ? now : { kind: "note", path: first.path };
  });
  // A press on the current page's item in the sidebar goes back to the list.
  let lastReset = props.reset?.() ?? 0;
  effect(() => {
    const tick = props.reset?.() ?? 0;
    if (tick === lastReset) return;
    lastReset = tick;
    opened.set(false);
  });

  const searchText = (text: string): void => {
    query.set(text);
    const ticket = (asked += 1);
    if (text.trim().length === 0) {
      hits.set(undefined);
      return;
    }
    if (untracked(hits) === undefined) hits.set({ state: "loading" });
    props.client.searchWiki({ q: text }).then(
      (found) => {
        if (ticket === asked) hits.set({ state: "loaded", value: found.notes });
      },
      (error: unknown) => {
        if (ticket === asked) hits.set({ state: "failed", message: messageOf(error) });
      },
    );
  };

  keymap.bind("mod+p", () => finding.set(true), { when: "always" });
  // Find a note comes and goes as a menu does.
  const presence = popupPresence(finding);

  const follow = (target: WikiTarget, from: { readonly path: string; readonly name: string }): void => {
    if (target.kind === "note") openNote(target.path);
    else shown.set({ kind: "missing", name: target.name, from });
  };

  const treeRow = (row: WikiRow): JSX.Element => {
    const folder = row.kind === "folder";
    const now = current();
    const on = !folder && now.kind === "note" && now.path === row.path;
    return (
      <BaseButton
        testID={`${row.kind}:${row.path}`}
        {...(folder ? { expanded: row.open } : { selected: on })}
        onPress={() => {
          if (!folder) {
            openNote(row.path);
            return;
          }
          const next = new Set(untracked(openFolders));
          if (row.open) next.delete(row.path);
          else next.add(row.path);
          openFolders.set(next);
        }}
        style={FILL}
        class={`h-(--size-control) flex-row items-center gap-[calc(var(--u)*6)] rounded-(--radius-8) pr-[calc(var(--u)*10)] pl-[calc(var(--u)*8)] focus-visible:ring-2 focus-visible:ring-now ${on ? "bg-hov" : "hover:bg-hov"}`}
      >
        {/* A level in is 16 further (the board's 8, 24). */}
        {row.depth === 0 ? null : <View style={{ width: 16 * row.depth - 6 }} />}
        <View class="w-3 shrink-0">{folder ? <Icon name={row.open ? "down" : "right"} color={token("weak")} size={12} /> : null}</View>
        <Text class={`min-w-0 flex-1 text-(length:--fs-ui-13) line-clamp-1 ${folder || on ? "font-medium text-ink" : "text-mid"}`}>{row.name}</Text>
        {folder && !row.open ? <Text class="text-xs tabular-nums text-weak">{String(row.count)}</Text> : null}
      </BaseButton>
    );
  };

  const hitRows = (found: readonly WikiHit[]): JSX.Element => (
    <View class="gap-px">
      <Text testID="hit-count" class="px-[calc(var(--u)*12)] pb-[calc(var(--u)*4)] text-xs text-weak">{WORDS.notesCount(found.length)}</Text>
      {found.map((hit) => {
        const on = (): boolean => {
          const now = current();
          return now.kind === "note" && now.path === hit.path;
        };
        return (
          <BaseButton
            testID={`hit:${hit.path}`}
            selected={on()}
            onPress={() => openNote(hit.path)}
            style={FILL}
            class={`gap-px rounded-(--radius-10) px-[calc(var(--u)*12)] py-[calc(var(--u)*8)] focus-visible:ring-2 focus-visible:ring-now ${on() ? "bg-hov" : "hover:bg-hov"}`}
          >
            <Text class="text-(length:--fs-ui-13) leading-[18px] font-medium text-ink line-clamp-1">{hit.name}</Text>
            <Text class="text-xs leading-[17px] text-mid line-clamp-2">
              {markedParts(hit.snippet, query()).map((part) =>
                part.marked ? <Text class="rounded-[3px] bg-now/18">{part.text}</Text> : part.text,
              )}
            </Text>
            {folderLine(hit.path) === "" ? null : <Text class="text-xs leading-4 text-weak line-clamp-1">{folderLine(hit.path)}</Text>}
          </BaseButton>
        );
      })}
    </View>
  );

  const list = (): JSX.Element => (
    <ListColumn
      heading={WORDS.wiki}
      count={() => notes().length}
      testID="wiki-list"
      {...(props.sidebarClosed === undefined ? {} : { sidebarClosed: props.sidebarClosed })}
      {...(props.saveListWidth === undefined ? {} : { saveListWidth: props.saveListWidth })}
    >
      <View class="mx-[calc(var(--u)*4)] mb-[calc(var(--u)*6)] h-(--size-control) flex-row items-center gap-[calc(var(--u)*8)] rounded-full bg-well px-[calc(var(--u)*10)] focus-within:ring-2 focus-within:ring-now">
        <Icon name="search" color={token("weak")} size={14} />
        <View class="min-w-0 flex-1">
          <Input
            testID="wiki-search"
            accessibilityLabel={WORDS.searchTheWiki}
            placeholder={WORDS.searchTheWiki}
            value={query()}
            onChange={({ value }) => searchText(value)}
            class="text-(length:--fs-ui-13) text-ink placeholder:text-weak"
          />
        </View>
        {query() === "" ? <Text class="text-xs text-weak">⌘P</Text> : null}
      </View>
      {() => {
        const now = loaded();
        if (now.state === "failed") return <LoadFailed testID="wiki-failed" text={now.message} onRetry={() => void reload()} />;
        const found = hits();
        if (found === undefined) return <View class="gap-px">{wikiRows(tree(), openFolders()).map(treeRow)}</View>;
        if (found.state === "failed") return <LoadFailed text={found.message} />;
        return found.state === "loaded" ? hitRows(found.value) : null;
      }}
    </ListColumn>
  );

  const sheet = (backButton: JSX.Element | null): JSX.Element => {
    const now = current();
    if (now.kind === "missing") {
      return (
        <Missing
          name={now.name}
          from={now.from.name}
          back={backButton}
          onBack={() => openNote(now.from.path)}
        />
      );
    }
    if (now.kind === "note") {
      return (
        <Reader
          client={props.client}
          path={now.path}
          notes={notes}
          back={backButton}
          onFind={() => finding.set(true)}
          follow={follow}
          openNote={openNote}
        />
      );
    }
    return <View class="flex-1" />;
  };

  return (
    <View class="flex-1 min-h-0">
      {() => {
        const now = loaded();
        if (now.state === "loaded" && now.value.length === 0) return <Empty />;
        return (
          <ListAndSheet list={list} sheet={sheet} open={opened} backLabel={WORDS.wiki} onBack={() => opened.set(false)} />
        );
      }}
      {() =>
        presence.present() ? (
          <FindNote
            presence={presence}
            client={props.client}
            onClose={() => finding.set(false)}
            onOpen={(path) => {
              finding.set(false);
              openNote(path);
            }}
            onSearchText={(text) => {
              finding.set(false);
              opened.set(false);
              searchText(text);
            }}
          />
        ) : null
      }
    </View>
  );
}

/** The sheet with a line in its middle, and its header. */
function Centered(props: { readonly heading: string; readonly back?: JSX.Element | null; readonly children?: JSX.Element }) {
  return (
    <View class="flex-1 min-h-0">
      <Toolbar edge>
        {props.back ?? null}
        <Text testID="crumb-name" class="text-sm font-semibold text-ink">{props.heading}</Text>
      </Toolbar>
      <View class="flex-1 items-center justify-center gap-[calc(var(--u)*6)] px-[calc(var(--u)*32)]">{props.children}</View>
    </View>
  );
}

/** WikiEmpty: no notes yet. */
function Empty() {
  return (
    <Sheet testID="wiki-empty">
      <Centered heading={WORDS.wiki}>
        <Text role="header" class="text-center text-(length:--fs-ui-15) leading-[22px] font-semibold text-ink">{WORDS.wikiEmpty}</Text>
        <Text class="max-w-[420px] text-center text-(length:--fs-ui-13) leading-[19px] text-weak">{WORDS.wikiEmptyLine}</Text>
      </Centered>
    </Sheet>
  );
}

/** WikiMissing: a link names a note nobody wrote. */
function Missing(props: { readonly name: string; readonly from: string; readonly back: JSX.Element | null; readonly onBack: () => void }) {
  return (
    <Centered heading={props.name} back={props.back}>
      <Text testID="missing" role="header" class="text-center text-(length:--fs-ui-15) leading-[22px] font-semibold text-ink">{WORDS.noNoteNamed(props.name)}</Text>
      <Text class="max-w-[420px] text-center text-(length:--fs-ui-13) leading-[19px] text-weak">{WORDS.linksToIt(props.from)}</Text>
      <View class="mt-2.5">
        <Button testID="missing-back" label={WORDS.backToNote(props.from)} onPress={props.onBack} />
      </View>
    </Centered>
  );
}

/** One note: its folders and name in the bar, its title and tags, its text with its links, and the notes that link to it. */
function Reader(props: {
  readonly client: OperadClient;
  readonly path: string;
  readonly notes: () => readonly WikiEntry[];
  readonly back: JSX.Element | null;
  readonly onFind: () => void;
  readonly follow: (target: WikiTarget, from: { readonly path: string; readonly name: string }) => void;
  readonly openNote: (path: string) => void;
}) {
  const name = props.path.split("/").pop()?.replace(/\.(?:md|markdown)$/iu, "") ?? props.path;
  // A note gone since the list was read is told in the app's words, not the server's.
  const { loaded, reload } = load(() =>
    props.client.readWikiNote({ path: props.path }).catch((error: unknown) => {
      if (error instanceof OperadApiError && error.status === 404) throw new Error(WORDS.noNoteNamed(name));
      throw error;
    }),
  );
  const folders = props.path.split("/").slice(0, -1);
  return (
    <View testID="wiki-reader" class="flex-1 min-h-0">
      <Toolbar edge actions={<IconButton testID="find-note" icon="search" label={WORDS.findANote} onPress={props.onFind} />}>
        {props.back}
        {folders.flatMap((folder) => [
          <Text class="text-(length:--fs-ui-13) text-weak">{folder}</Text>,
          <Text class="mx-1 text-(length:--fs-ui-13) text-faint">/</Text>,
        ])}
        <Text testID="crumb-name" class="min-w-0 text-sm font-semibold text-ink line-clamp-1">{name}</Text>
      </Toolbar>
      <Scroll testID="wiki-scroll" class="flex-1 min-h-0" contentClass="w-full pt-[calc(var(--u)*16)]">
        <Column>
          {() => {
            const now = loaded();
            if (now.state === "failed") return <LoadFailed testID="note-failed" text={now.message} onRetry={() => void reload()} />;
            if (now.state === "loading") return null;
            return <NoteBody note={now.value} notes={props.notes} follow={props.follow} openNote={props.openNote} />;
          }}
        </Column>
      </Scroll>
    </View>
  );
}

/** A note's title, tags and Markdown with its links; the manual's pages (help.tsx) are read in it too. */
export function NoteBody(props: {
  readonly note: WikiNote;
  readonly notes: () => readonly WikiEntry[];
  readonly follow: (target: WikiTarget, from: { readonly path: string; readonly name: string }) => void;
  readonly openNote: (path: string) => void;
  /** A pressed link that is none of the notes'; without it nothing opens. */
  readonly onOther?: (url: string) => void;
}) {
  const note = props.note;
  const links = new WikiLinks(note.links);
  const document = links.linked(TextView.parse(bodyWithoutTitle(note.text, note.title), null, [{ ...WIKILINK_EXTENSION }]), token("weak"));
  const from = { path: note.path, name: note.name };
  return (
    <View class="gap-[calc(var(--u)*16)]">
      <View>
        <Text
          testID="note-title"
          role="header"
          style={readStyle()}
          class="font-(family-name:--font-read) text-(length:--size-title) leading-[1.3] font-semibold tracking-[-0.018em] text-ink"
        >
          {note.title}
        </Text>
        {note.tags.length === 0 ? null : (
          <Text testID="note-tags" class="mt-1.5 text-xs leading-4 text-weak">{note.tags.join(", ")}</Text>
        )}
      </View>
      <TextView
        testID="note-text"
        document={document}
        links="report"
        selectable
        onLinkPress={(event) => {
          const target = links.pressed(event.url);
          if (target !== undefined) props.follow(target, from);
          else props.onOther?.(event.url);
        }}
        contextMenu={[{ id: "copy" }]}
        classes={{
          root: "font-(family-name:--font-read) text-(length:--size-reading) leading-(length:--size-reading-line) text-ink",
          paragraph: "font-(family-name:--font-read) text-(length:--size-reading) leading-(length:--size-reading-line) text-ink",
          heading: "font-(family-name:--font-read) font-semibold text-ink",
          link: "text-now",
          blockquote: "text-mid",
          code: "font-mono text-(length:--fs-code-13)",
        }}
        styles={{ root: readStyle(), paragraph: readStyle(), heading: headingStyle() }}
      />
      {note.linkedFrom.length === 0 ? null : (
        <View testID="linked-from" class="mt-2 border-t border-edge pt-4">
          <View class="mb-1.5 flex-row items-baseline gap-2">
            <Text role="header" class="text-(length:--fs-ui-13) leading-[18px] font-semibold text-mid">{WORDS.linkedFrom}</Text>
            <Text class="text-(length:--fs-ui-13) tabular-nums text-weak">{String(note.linkedFrom.length)}</Text>
          </View>
          {note.linkedFrom.map((back) => (
            <BaseButton
              testID={`linked:${back.path}`}
              onPress={() => props.openNote(back.path)}
              style={FILL}
              class="mx-[calc(var(--u)*-10)] min-h-8 flex-row items-baseline gap-3 rounded-(--radius-8) px-2.5 py-1.5 hover:bg-fill focus-visible:ring-2 focus-visible:ring-now"
            >
              <Text class="shrink-0 text-(length:--fs-ui-13) leading-[19px] font-medium text-ink">{backlinkName(back, props.notes())}</Text>
              <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) leading-[19px] text-weak line-clamp-1">{back.excerpt}</Text>
            </BaseButton>
          ))}
        </View>
      )}
    </View>
  );
}

/** WikiFind: a note by its name. ↵ opens the chosen one, ⇥ searches the text with the words, esc closes. */
function FindNote(props: {
  readonly presence: { readonly style: () => Record<string, unknown> };
  readonly client: OperadClient;
  readonly onClose: () => void;
  readonly onOpen: (path: string) => void;
  readonly onSearchText: (text: string) => void;
}) {
  const query = signal("");
  const found = signal<readonly WikiFoundNote[]>([]);
  const active = signal(0);
  let asked = 0;
  const ask = (text: string): void => {
    const ticket = (asked += 1);
    props.client.findWikiNotes({ q: text }).then(
      (answer) => {
        if (ticket !== asked) return;
        found.set(answer.notes);
        active.set(0);
      },
      () => undefined,
    );
  };
  ask("");
  const open = (): void => {
    const chosen = untracked(found)[untracked(active)];
    if (chosen !== undefined) props.onOpen(chosen.path);
  };
  keymap.bind(
    {
      escape: () => props.onClose(),
      tab: () => props.onSearchText(untracked(query)),
      up: () => active.set(Math.max(0, untracked(active) - 1)),
      down: () => active.set(Math.min(untracked(found).length - 1, untracked(active) + 1)),
    },
    { when: "always" },
  );
  return (
    <View class="absolute inset-0">
      <BaseButton testID="find-scrim" accessibilityLabel={WORDS.close} onPress={props.onClose} style={FILL} class="absolute inset-0 bg-black/18" />
      <View
        testID="find-dialog"
        role="dialog"
        accessibilityLabel={WORDS.findANote}
        style={{ boxShadow: shadow("pop"), ...props.presence.style() }}
        class="absolute top-24 w-[560px] self-center rounded-2xl bg-menu p-1.5"
      >
        <View class="mb-1.5 h-11 flex-row items-center gap-2.5 border-b border-edge px-3">
          <Icon name="search" color={token("weak")} />
          <View class="min-w-0 flex-1">
            <Input
              testID="find-input"
              autoFocus
              accessibilityLabel={WORDS.findANote}
              value={query()}
              onChange={({ value }) => {
                query.set(value);
                ask(value);
              }}
              onSubmit={open}
              class="text-(length:--fs-ui-15) text-ink"
            />
          </View>
          <Text class="text-xs text-weak">{WORDS.findANote}</Text>
        </View>
        <View role="listbox" accessibilityLabel={WORDS.findANote}>
          {found().map((note, index) => (
            <BaseButton
              testID={`found:${note.path}`}
              role="option"
              selected={active() === index}
              onPress={() => props.onOpen(note.path)}
              style={FILL}
              class={`h-9 flex-row items-center gap-3 rounded-(--radius-10) px-3 ${active() === index ? "bg-fill" : "hover:bg-fill"}`}
            >
              <Text class="shrink-0 text-(length:--fs-ui-13) font-medium text-ink">
                {markedName(note.name, note.marks).map((part) =>
                  part.marked ? <Text class="font-semibold text-now">{part.text}</Text> : part.text,
                )}
              </Text>
              <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) text-weak line-clamp-1">{folderLine(note.path)}</Text>
            </BaseButton>
          ))}
        </View>
        <View class="mt-1.5 flex-row gap-4 border-t border-edge px-3 pt-2 pb-1">
          <Text class="text-xs text-weak">{`↵ ${WORDS.openNote}`}</Text>
          <Text class="text-xs text-weak">{`⇥ ${WORDS.searchTheText}`}</Text>
          <View class="flex-1" />
          <Text class="text-xs text-weak">esc</Text>
        </View>
      </View>
    </View>
  );
}
