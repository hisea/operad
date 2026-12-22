// The Help page: the user manual the app carries (docs/user/), read only. It has no board; it is laid out as the Wiki
// page is and read in the same reader. Beside the sheet, the list: "Help", the field that searches the text, and the
// pages under the headings of the manual's index. On the sheet, one page. A link to another page opens it, an https link
// opens in the browser, and nothing is asked of a server. The logic is ../src/logic/manual.ts.
import { computed, effect, Scroll, signal, Text, token, untracked, View } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import type { JSX } from "nsh/types";
import { httpsLink } from "../src/logic/links";
import { MANUAL_INDEX, manualGroups, manualNote, manualPage, searchManual, type ManualHit } from "../src/logic/manual";
import { markedParts } from "../src/logic/wiki";
import { WORDS } from "../src/logic/words";
import { FILL } from "./motion";
import { ListAndSheet, ListColumn } from "./pages";
import { Column, Icon, Toolbar } from "./ui";
import { NoteBody } from "./wiki";

export function HelpPage(props: {
  /** Opens a page's link in the browser; only https links are given to it. */
  readonly openLink: (url: string) => void;
  readonly sidebarClosed?: () => boolean;
  readonly saveListWidth?: (width: number) => void;
  readonly reset?: () => number;
}) {
  const shown = signal(MANUAL_INDEX);
  /** In a narrow window: the sheet is shown, not the list. */
  const opened = signal(false);
  const query = signal("");
  const hits = computed((): readonly ManualHit[] | undefined => (query().trim() === "" ? undefined : searchManual(query())));

  const open = (path: string): void => {
    shown.set(path);
    opened.set(true);
  };
  // A press on the current page's item in the sidebar goes back to the list.
  let lastReset = props.reset?.() ?? 0;
  effect(() => {
    const tick = props.reset?.() ?? 0;
    if (tick === lastReset) return;
    lastReset = tick;
    opened.set(false);
  });

  const pageRow = (path: string, title: string): JSX.Element => {
    const on = shown() === path;
    return (
      <BaseButton
        testID={`page:${path}`}
        selected={on}
        onPress={() => open(path)}
        style={FILL}
        class={`h-(--size-control) flex-row items-center rounded-(--radius-8) px-[calc(var(--u)*12)] focus-visible:ring-2 focus-visible:ring-now ${on ? "bg-hov" : "hover:bg-hov"}`}
      >
        <Text class={`min-w-0 flex-1 text-(length:--fs-ui-13) line-clamp-1 ${on ? "font-medium text-ink" : "text-mid"}`}>{title}</Text>
      </BaseButton>
    );
  };

  const hitRow = (hit: ManualHit): JSX.Element => {
    const on = shown() === hit.page.path;
    return (
      <BaseButton
        testID={`hit:${hit.page.path}`}
        selected={on}
        onPress={() => open(hit.page.path)}
        style={FILL}
        class={`gap-0.5 rounded-(--radius-10) px-[calc(var(--u)*12)] py-[calc(var(--u)*8)] focus-visible:ring-2 focus-visible:ring-now ${on ? "bg-hov" : "hover:bg-hov"}`}
      >
        <Text class="text-(length:--fs-ui-13) leading-[18px] font-medium text-ink line-clamp-1">{hit.page.title}</Text>
        <Text class="text-xs leading-[17px] text-mid line-clamp-2">
          {markedParts(hit.snippet, query()).map((part) => (part.marked ? <Text class="rounded-[3px] bg-now/18">{part.text}</Text> : part.text))}
        </Text>
      </BaseButton>
    );
  };

  const list = (): JSX.Element => (
    <ListColumn
      heading={WORDS.help}
      testID="help-list"
      {...(props.sidebarClosed === undefined ? {} : { sidebarClosed: props.sidebarClosed })}
      {...(props.saveListWidth === undefined ? {} : { saveListWidth: props.saveListWidth })}
    >
      <View class="mx-[calc(var(--u)*4)] mb-[calc(var(--u)*6)] h-(--size-control) flex-row items-center gap-[calc(var(--u)*8)] rounded-full bg-well px-[calc(var(--u)*10)] focus-within:ring-2 focus-within:ring-now">
        <Icon name="search" color={token("weak")} size={14} />
        <View class="min-w-0 flex-1">
          <Input
            testID="help-search"
            accessibilityLabel={WORDS.searchTheManual}
            placeholder={WORDS.searchTheManual}
            value={query()}
            onChange={({ value }) => query.set(value)}
            class="text-(length:--fs-ui-13) text-ink placeholder:text-weak"
          />
        </View>
      </View>
      {() => {
        const found = hits();
        if (found === undefined) {
          return (
            <View class="gap-0.5">
              {manualGroups().map((group) => (
                <View class="gap-0.5">
                  {group.title === "" ? null : (
                    <Text role="header" class="px-[calc(var(--u)*12)] pt-[calc(var(--u)*12)] pb-[calc(var(--u)*4)] text-xs text-weak">{group.title}</Text>
                  )}
                  {group.pages.map((page) => pageRow(page.path, page.title))}
                </View>
              ))}
            </View>
          );
        }
        if (found.length === 0) return <Text testID="help-nothing" class="px-[calc(var(--u)*12)] text-(length:--fs-ui-13) text-weak">{WORDS.empty}</Text>;
        return <View class="gap-0.5">{found.map(hitRow)}</View>;
      }}
    </ListColumn>
  );

  const sheet = (backButton: JSX.Element | null): JSX.Element => {
    const page = manualPage(shown());
    if (page === undefined) return <View class="flex-1" />;
    return (
      <View testID="help-reader" class="flex-1 min-h-0">
        <Toolbar edge>
          {backButton}
          <Text testID="crumb-name" class="min-w-0 text-sm font-semibold text-ink line-clamp-1">{page.title}</Text>
        </Toolbar>
        <Scroll testID="help-scroll" class="flex-1 min-h-0" contentClass="w-full pt-[calc(var(--u)*16)]">
          <Column>
            {untracked(() => (
              <NoteBody
                note={manualNote(page)}
                notes={() => []}
                follow={(target) => {
                  if (target.kind === "note") open(target.path);
                }}
                openNote={open}
                onOther={(url) => {
                  const link = httpsLink(url);
                  if (link !== undefined) props.openLink(link);
                }}
              />
            ))}
          </Column>
        </Scroll>
      </View>
    );
  };

  return <ListAndSheet list={list} sheet={sheet} open={opened} backLabel={WORDS.help} onBack={() => opened.set(false)} />;
}
