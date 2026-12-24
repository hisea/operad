// The list of commands (boards Commands, CommandsFilter, CommandsWiki, CommandsNone): Shift+Command+P or
// Control+Shift+P open it over any page. What it lists is ../src/logic/commands.ts; the panel is ./finder.tsx, Find a
// note's. It reads the server only twice: whether there is a wiki when it opens, and the tasks and topics at the
// first letter typed. Search the wiki turns the field into the search of the notes' text.
import { announce, cleanup, computed, effect, keymap, Scroll, signal, Text, token, untracked, View, type JSX, type ViewRef } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { Bot, OperadClient, Project, TaskSummary, Topic, WikiHit } from "../src/api/operad-api";
import { commandList, movedRow, rowName, selectedRow, WIKI_PAUSE_MS, type CommandKind, type CommandRow, type CommandTarget } from "../src/logic/commands";
import { markedRuns } from "../src/logic/fuzzy";
import { menuMark, menuRow, menuWeak } from "../src/logic/menurow";
import { messageOf } from "../src/logic/host";
import { folderLine, markedParts } from "../src/logic/wiki";
import { WORDS } from "../src/logic/words";
import { Finder } from "./finder";
import { FILL } from "./motion";
import { Icon } from "./ui";

/** A row of the list in the mode shown: a command or a place, or a note found by its text. */
type Shown = { readonly key: string; readonly command: CommandRow; readonly hit?: undefined } | { readonly key: string; readonly hit: WikiHit; readonly command?: undefined };

const kindWord = (of: CommandKind): string => ({ projects: WORDS.projects, bots: WORDS.bots, topics: WORDS.topics, tasks: WORDS.tasks })[of];

/** What a screen reader is told of a command row, and says as its accessible name: a "+N" row names its kind and count. */
const rowLabel = (command: CommandRow): string =>
  command.target.kind === "more" ? `${kindWord(command.target.of)} ${command.title}` : rowName(command);

export function CommandsPanel(props: {
  readonly client: OperadClient | undefined;
  readonly presence: { readonly style: () => Record<string, unknown> };
  readonly connected: () => boolean;
  /** Whether the app shows its pages, and not only the pairing page. */
  readonly pages: () => boolean;
  /** Whether the server has a wiki, as last read; the panel reads it again. */
  readonly wiki: () => boolean;
  /** What the server behind `from` answered: the app drops it once it uses another. */
  readonly onWiki: (from: OperadClient, there: boolean) => void;
  readonly projects: () => readonly Project[];
  readonly bots: () => readonly Bot[];
  readonly asking: (task: TaskSummary) => boolean;
  readonly onClose: () => void;
  readonly onGo: (target: CommandTarget) => void;
  readonly onNote: (path: string) => void;
}) {
  const query = signal("");
  const mode = signal<"commands" | "wiki">("commands");
  const chosen = signal<string | undefined>(undefined);
  const expanded = signal<ReadonlySet<CommandKind>>(new Set());
  const tasks = signal<readonly TaskSummary[]>([]);
  const scheduled = signal<ReadonlySet<string>>(new Set());
  const topics = signal<ReadonlyMap<string, readonly Topic[]>>(new Map());
  const hits = signal<{ readonly notes: readonly WikiHit[]; readonly query: string } | undefined>(undefined);
  const failure = signal<string | undefined>(undefined);
  let field: ViewRef | undefined;
  /** An answer that comes once the panel is gone, or after a later question, is dropped. */
  let gone = false;
  let asked = 0;
  let placesRead = false;
  let pause: ReturnType<typeof setTimeout> | undefined;
  const stopPause = (): void => {
    if (pause !== undefined) clearTimeout(pause);
    pause = undefined;
  };
  cleanup(() => {
    gone = true;
    stopPause();
  });

  const client = props.client;
  const connected = untracked(props.connected);
  if (client !== undefined && connected) {
    // A server with no wiki refuses this; one with an empty wiki answers with no notes.
    client.findWikiNotes({ q: "" }).then(
      () => {
        if (!gone) props.onWiki(client, true);
      },
      () => {
        if (!gone) props.onWiki(client, false);
      },
    );
  }

  /** The tasks and topics, read once for this opening, at the first letter typed. */
  const readPlaces = (): void => {
    if (placesRead || client === undefined || !untracked(props.connected)) return;
    placesRead = true;
    Promise.all([
      client.listTasks(),
      // A server without scheduled tasks has none to leave out.
      client.listScheduled().then(
        (list) => list.scheduled,
        () => [],
      ),
    ]).then(
      ([list, repeating]) => {
        if (gone) return;
        scheduled.set(new Set(repeating.map((item) => item.id)));
        tasks.set(list.tasks);
      },
      () => undefined,
    );
    for (const bot of untracked(props.bots)) {
      client.listTopics(bot.id).then(
        (list) => {
          if (!gone) topics.update((now) => new Map(now).set(bot.id, list.topics));
        },
        () => undefined,
      );
    }
  };

  const searchWiki = (text: string): void => {
    stopPause();
    const ticket = (asked += 1);
    failure.set(undefined);
    if (text.trim() === "" || client === undefined) {
      hits.set(undefined);
      return;
    }
    pause = setTimeout(() => {
      client.searchWiki({ q: text }).then(
        (found) => {
          if (!gone && ticket === asked) hits.set({ notes: found.notes, query: text });
        },
        (error: unknown) => {
          if (gone || ticket !== asked) return;
          hits.set(undefined);
          failure.set(messageOf(error));
        },
      );
    }, WIKI_PAUSE_MS);
  };

  const groups = computed(() =>
    commandList(
      {
        connected: props.connected(),
        pages: props.pages(),
        wiki: props.wiki(),
        findNoteKeys: keymap.label("mod+p"),
        projects: props.projects(),
        bots: props.bots(),
        topics: topics(),
        tasks: tasks(),
        scheduled: scheduled(),
        asking: props.asking,
      },
      query(),
      expanded(),
    ),
  );
  const rows = computed((): readonly Shown[] =>
    mode() === "wiki"
      ? (hits()?.notes ?? []).map((hit) => ({ key: `note:${hit.path}`, hit }))
      : groups().flatMap((group) => group.map((command) => ({ key: command.key, command }))),
  );
  const selected = computed((): string | undefined => selectedRow(rows(), chosen())?.key);

  const refs = new Map<string, ViewRef>();
  // The selected row is told and kept in view, also the first one when the panel opens.
  let last: string | undefined;
  let first = true;
  effect(() => {
    const key = selected();
    if (key === last) return;
    last = key;
    if (key === undefined) return;
    const initial = first;
    first = false;
    untracked(() => {
      const row = rows().find((one) => one.key === key);
      if (row !== undefined) announce(row.command === undefined ? row.hit.name : rowLabel(row.command));
      if (!initial) refs.get(key)?.reveal({ vertical: "nearest", animated: false });
    });
  });

  const activate = (row: Shown): void => {
    if (row.command === undefined) {
      props.onNote(row.hit.path);
      return;
    }
    const target = row.command.target;
    if (target.kind === "search-wiki") {
      query.set("");
      chosen.set(undefined);
      mode.set("wiki");
      field?.focus();
      return;
    }
    if (target.kind === "more") {
      // The first row it shows takes the place, and the selection.
      const at = untracked(rows).findIndex((one) => one.key === row.key);
      expanded.set(new Set([...untracked(expanded), target.of]));
      chosen.set(untracked(rows)[at]?.key);
      field?.focus();
      return;
    }
    props.onGo(target);
  };

  const back = (): void => {
    searchWiki("");
    query.set("");
    chosen.set(undefined);
    mode.set("commands");
  };

  const move = (step: 1 | -1): void => {
    chosen.set(movedRow(untracked(rows).map((row) => row.key), untracked(selected), step));
  };
  keymap.bind(
    {
      escape: () => props.onClose(),
      up: () => move(-1),
      down: () => move(1),
      // The keyboard stays in the field.
      tab: () => undefined,
      "shift+tab": () => undefined,
    },
    { when: "always" },
  );
  // Backspace in the empty field of the search goes back to the commands; anywhere else it only deletes.
  effect(() => {
    if (mode() !== "wiki" || query() !== "") return;
    return untracked(() => keymap.bind("backspace", back, { when: "always" }));
  });

  const select = (row: Shown) => ({
    ref: (element: ViewRef) => refs.set(row.key, element),
    role: "option" as const,
    selected: selected() === row.key,
    onPress: () => activate(row),
  });

  const marked = (key: string, text: string, marks: readonly number[]): JSX.Element =>
    markedRuns(text, marks).map((part) => (part.marked ? <Text class={`font-semibold ${menuMark(selected() === key)}`}>{part.text}</Text> : part.text));

  const commandRow = (row: Shown & { readonly command: CommandRow }): JSX.Element => {
    const command = row.command;
    if (command.more !== undefined) {
      return (
        <BaseButton
          testID={`command:${row.key}`}
          {...select(row)}
          style={FILL}
          accessibilityLabel={rowLabel(command)}
          class={`group h-[calc(var(--u)*30)] flex-row items-center gap-2.5 rounded-(--radius-10) px-3 ${menuRow(selected() === row.key)}`}
        >
          <View class="w-4 items-center">
            <Icon name="right" color={token("weak")} size={14} />
          </View>
          <Text class={`text-(length:--fs-ui-13) tabular-nums ${menuWeak(selected() === row.key)}`}>{command.title}</Text>
        </BaseButton>
      );
    }
    return (
      <BaseButton
        testID={`command:${row.key}`}
        {...select(row)}
        style={FILL}
        accessibilityLabel={rowLabel(command)}
        class={`group h-9 flex-row items-center gap-2.5 rounded-(--radius-10) px-3 ${menuRow(selected() === row.key)}`}
      >
        <View class="w-4 items-center">
          {command.state === undefined ? (
            <Icon name={command.icon ?? "right"} color={token("weak")} />
          ) : (
            <Icon name={command.state.name} color={token(command.state.color)} mark={token("menu")} />
          )}
        </View>
        <Text class="max-w-[calc(var(--u)*340)] shrink-0 text-(length:--fs-ui-13) font-medium text-ink line-clamp-1">{marked(row.key, command.title, command.marks)}</Text>
        <Text class={`min-w-0 flex-1 text-(length:--fs-ui-13) line-clamp-1 ${menuWeak(selected() === row.key)}`}>{command.beside ?? ""}</Text>
        {command.end === undefined ? null : <Text class={`text-xs tabular-nums ${menuWeak(selected() === row.key)}`}>{command.end}</Text>}
      </BaseButton>
    );
  };

  const hitRow = (row: Shown & { readonly hit: WikiHit }): JSX.Element => (
    <BaseButton
      testID={`command:${row.key}`}
      {...select(row)}
      style={FILL}
      accessibilityLabel={row.hit.name}
      class={`group rounded-(--radius-10) px-3 py-[calc(var(--u)*7)] ${menuRow(selected() === row.key)}`}
    >
      <View class="flex-row items-baseline gap-3">
        <Text class="shrink-0 text-(length:--fs-ui-13) leading-[18px] font-medium text-ink">{row.hit.name}</Text>
        <Text class={`min-w-0 flex-1 text-(length:--fs-ui-13) leading-[18px] line-clamp-1 ${menuWeak(selected() === row.key)}`}>{folderLine(row.hit.path)}</Text>
      </View>
      <Text class="text-(length:--fs-ui-13) leading-[18px] text-mid line-clamp-1">
        {markedParts(row.hit.snippet, hits()?.query ?? "").map((part) => (part.marked ? <Text class={`font-semibold ${menuMark(selected() === row.key)}`}>{part.text}</Text> : part.text))}
      </Text>
    </BaseButton>
  );

  const nothing = (): JSX.Element => (
    <View testID="commands-empty" class="h-9 flex-row items-center px-3">
      <Text class="text-(length:--fs-ui-13) text-weak">{WORDS.empty}</Text>
    </View>
  );

  const list = (): JSX.Element => {
    const now = rows();
    if (mode() === "wiki") {
      const line = failure();
      if (line !== undefined) {
        return (
          <View class="px-3 py-2">
            <Text class="text-(length:--fs-ui-13) text-err">{line}</Text>
          </View>
        );
      }
      if (hits() !== undefined && now.length === 0) return nothing();
      return <View>{now.map((row) => (row.hit === undefined ? null : hitRow(row)))}</View>;
    }
    if (now.length === 0) return nothing();
    return (
      <View>
        {groups().map((group, at) => (
          <View>
            {at === 0 ? null : <View class="mx-3 my-1.5 h-px bg-edge" />}
            {group.map((command) => commandRow({ key: command.key, command }))}
          </View>
        ))}
      </View>
    );
  };

  return (
    <Finder
      testID="commands"
      presence={props.presence}
      label={mode() === "wiki" ? WORDS.searchTheWiki : "operad"}
      fieldLabel={mode() === "wiki" ? WORDS.searchTheWiki : "operad"}
      value={query()}
      onChange={(value) => {
        query.set(value);
        chosen.set(undefined);
        if (untracked(mode) === "wiki") {
          searchWiki(value);
          return;
        }
        expanded.set(new Set());
        if (value.trim() !== "") readPlaces();
      }}
      onSubmit={() => {
        const row = untracked(rows).find((one) => one.key === untracked(selected));
        if (row !== undefined) activate(row);
      }}
      onClose={props.onClose}
      hint={mode() === "wiki" ? WORDS.searchTheWiki : keymap.label("mod+shift+p")}
      inputRef={(input) => {
        field = input;
      }}
      foot={rows().length === 0 ? null : <Text class="text-xs text-weak">{`↵ ${WORDS.openNote}`}</Text>}
    >
      <Scroll testID="commands-rows" class="max-h-[calc(var(--u)*520)]">
        {list()}
      </Scroll>
    </Finder>
  );
}
