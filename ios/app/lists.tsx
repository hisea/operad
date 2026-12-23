// Projects (board Projects) and Bots (board Bots): plain lists, a row for each with its name, a line under it, the
// number of what waits on it (the Inbox's items) and a chevron. A row opens the chat of the project or the bot
// (a project's row opens its tasks, ./project.tsx). The lists are the connection's, which follows the server.
import { computed, network, Scroll, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { Owner } from "../../desktop/src/api/operad-api";
import { waitingOn } from "../../desktop/src/logic/phonetasks";
import { tabTitle } from "../../desktop/src/logic/phonetabs";
import { WORDS } from "../../desktop/src/logic/words";
import type { Connection } from "./connection";
import type { Opened } from "./inbox";
import { Glyph, PageHeader, ReconnectingLine, RoundButton } from "./ui";
import { wikiOpened } from "./wiki";
import type { JSX } from "nsh/types";

interface ListRow {
  readonly id: string;
  readonly name: string;
  readonly line: string | undefined;
  readonly chat: string;
  readonly owner: Owner;
}

function OwnerRow(props: { readonly row: ListRow; readonly count: () => number; readonly last: boolean; readonly onPress: () => void }) {
  const { row } = props;
  return (
    <BaseButton
      testID={`owner:${row.owner.type}:${row.id}`}
      accessibilityLabel={row.name}
      onPress={props.onPress}
      class={`min-h-[66px] w-full flex-row items-center gap-3 py-[11px] focus-visible:ring-2 focus-visible:ring-now ${props.last ? "" : "border-b border-ink/9"}`}
    >
      <View class="min-w-0 flex-1">
        <Text class="text-base leading-[22px] font-semibold text-ink line-clamp-1">{row.name}</Text>
        {row.line === undefined ? null : <Text class="text-sm leading-[18px] text-mid line-clamp-1">{row.line}</Text>}
      </View>
      {() => (props.count() === 0 ? null : <Text testID={`count:${row.id}`} class="text-base font-semibold tabular-nums text-now">{String(props.count())}</Text>)}
      <Glyph name="right" color={token("weak")} />
    </BaseButton>
  );
}

function OwnerList(props: {
  readonly testID: string;
  readonly title: string;
  readonly rows: () => readonly ListRow[] | undefined;
  readonly connection: Connection;
  readonly onOpen: (opened: Opened) => void;
  readonly from: string;
  /** What a row opens: a bot's page, or a project's. */
  readonly opens: "botPage" | "projectPage";
  /** What stands at the right of the title. */
  readonly action?: JSX.Element;
}) {
  const empty = computed(() => props.rows()?.length === 0);
  return (
    <View testID={props.testID} class="min-h-0 flex-1 bg-sheet">
      <PageHeader title={props.title}>{props.action}</PageHeader>
      {() => (props.connection.waiting() || !props.connection.live() || !network().online ? <ReconnectingLine text={WORDS.reconnecting} /> : null)}
      <Scroll testID={`${props.testID}-list`} class="flex-1" contentClass="px-3 pb-6">
        {() =>
          empty() ? (
            <Text testID={`${props.testID}-empty`} class="mx-2 text-base leading-6 text-mid">
              {WORDS.empty}
            </Text>
          ) : null
        }
        {() => {
          const rows = props.rows() ?? [];
          return (
            <View class="px-2">
              {rows.map((row, at) => (
                <OwnerRow
                  row={row}
                  last={at === rows.length - 1}
                  count={() => waitingOn(props.connection.inbox(), row.owner)}
                  onPress={() => props.onOpen({ chat: row.chat, title: row.name, owner: row.owner, from: props.from, [props.opens]: true })}
                />
              ))}
            </View>
          );
        }}
      </Scroll>
    </View>
  );
}

export function ProjectsPage(props: { readonly connection: Connection; readonly onOpen: (opened: Opened) => void }) {
  const rows = computed((): readonly ListRow[] | undefined =>
    props.connection.projects.value()?.projects.map((project) => ({
      id: project.id,
      name: project.name ?? project.id,
      line: undefined,
      chat: project.chat,
      owner: { type: "project", id: project.id },
    })),
  );
  return <OwnerList opens="projectPage" testID="projects" title={tabTitle("projects")} rows={rows} connection={props.connection} onOpen={props.onOpen} from={tabTitle("projects")} />;
}

export function BotsPage(props: { readonly connection: Connection; readonly onOpen: (opened: Opened) => void }) {
  const rows = computed((): readonly ListRow[] | undefined =>
    props.connection.bots.value()?.bots.map((bot) => ({
      id: bot.id,
      name: bot.name,
      line: bot.agent,
      chat: bot.chat,
      owner: { type: "bot", id: bot.id },
    })),
  );
  // The book button: the way into the wiki (board BotsWiki).
  const wiki = (
    <RoundButton
      testID="open-wiki"
      icon="book"
      label={WORDS.wiki}
      color={token("mid")}
      onPress={() => props.onOpen(wikiOpened({ at: "home" }, WORDS.wiki, tabTitle("bots")))}
    />
  );
  return <OwnerList opens="botPage" testID="bots" title={tabTitle("bots")} rows={rows} connection={props.connection} onOpen={props.onOpen} from={tabTitle("bots")} action={wiki} />;
}
