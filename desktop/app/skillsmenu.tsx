// The skills menu of a bot's message field (board ComposerSkills): the round button beside the plus, and over the field
// a search, the skills, the tool servers to look at, and the way to the bot's settings.
import { computed, effect, keymap, linkedSignal, Scroll, Text, token, untracked, View } from "nsh";
import { Button as BaseButton, Input, Popover } from "nsh/base";
import type { ViewRef } from "nsh/types";
import type { ChatTools } from "../src/api/operad-api";
import { moved } from "../src/logic/botmenu";
import { filterSkills, serverStateWord } from "../src/logic/skillsmenu";
import { WORDS } from "../src/logic/words";
import { FILL, popupMotion } from "./motion";
import type { ToolsMenuData } from "./skills";
import { Icon } from "./ui";

/** The part of a bot's settings a row of the menu opens. */
export type SettingsPart = "skills" | "servers";

const HEADING = "px-[calc(var(--u)*10)] pt-[calc(var(--u)*6)] pb-[calc(var(--u)*4)] text-xs leading-4 text-weak";
const PART = "mt-[calc(var(--u)*4)] border-t border-edge pt-[calc(var(--u)*4)]";
const ROW = "h-[calc(var(--u)*32)] w-full shrink-0 flex-row items-center rounded-(--radius-10) hover:bg-fill focus-visible:ring-2 focus-visible:ring-now";

function Nothing(props: { readonly testID: string }) {
  return (
    <Text testID={props.testID} class="px-[calc(var(--u)*10)] pt-[calc(var(--u)*4)] pb-[calc(var(--u)*10)] text-(length:--fs-ui-13) leading-[18px] text-weak">
      {WORDS.empty}
    </Text>
  );
}

export function SkillsMenu(props: {
  readonly data: ToolsMenuData;
  /** The place over the message field the menu opens at. */
  readonly anchor: () => ViewRef | undefined;
  /** How tall the menu may be, so that it stays over the field also when the field is tall. */
  readonly room: () => number | undefined;
  readonly open: () => boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** A skill was chosen. */
  readonly onChoose: (name: string) => void;
  /** After the menu has gone because a skill was chosen: the field takes the focus. */
  readonly onChosen: () => void;
  readonly onManage: (part: SettingsPart) => void;
}) {
  // The search and the marked row start again at each opening.
  const query = linkedSignal(() => {
    props.open();
    return "";
  });
  const tools = (): ChatTools => props.data.tools() ?? { skills: [], toolServers: [] };
  const shown = computed(() => filterSkills(tools().skills, query()));
  const searching = computed(() => tools().skills.length > 0);
  const active = linkedSignal(() => {
    props.open();
    return 0;
  });
  const rows = new Map<number, ViewRef>();
  // The rows that can take the focus when there is no search field.
  let firstServer: ViewRef | undefined;
  let manageRow: ViewRef | undefined;
  let trigger: ViewRef | undefined;
  // Who gets the focus once the menu has gone: the field after a choice, the button after Escape or a press of it.
  // A press somewhere else keeps what it pressed, and the bot's settings are another page.
  let next: "field" | "button" | undefined;
  const change = (open: boolean, reason: string): void => {
    if (open) props.data.read();
    else if (reason !== "pressOutside") next = "button";
    props.onOpenChange(open);
  };
  const choose = (at: number): void => {
    const skill = untracked(shown)[at];
    if (skill === undefined) return;
    next = "field";
    props.onChoose(skill.name);
    props.onOpenChange(false);
  };
  const manage = (part: SettingsPart): void => {
    next = undefined;
    props.onOpenChange(false);
    props.onManage(part);
  };
  const mark = (at: number): void => {
    active.set(at);
    void Promise.resolve().then(() => rows.get(at)?.reveal({ vertical: "nearest", animated: false }));
  };
  // The arrows go through the skills while the search field keeps the focus.
  effect(() => {
    if (!props.open()) return undefined;
    const count = (): number => untracked(shown).length;
    return keymap.bind(
      {
        up: () => mark(moved(untracked(active), count(), "up")),
        down: () => mark(moved(untracked(active), count(), "down")),
        home: () => mark(0),
        end: () => mark(Math.max(0, count() - 1)),
      },
      { when: "always" },
    );
  });
  // A list read again may be shorter than where the mark was.
  effect(() => {
    if (shown().length <= untracked(active)) active.set(0);
  });
  const content = () => (
    <View testID="skills-popup" role="dialog" accessibilityLabel={WORDS.skills} class="min-h-0 shrink">
      {() =>
        searching() ? (
          <View class="mb-[calc(var(--u)*6)] h-[calc(var(--u)*32)] shrink-0 flex-row items-center gap-[calc(var(--u)*8)] rounded-(--radius-10) bg-well px-[calc(var(--u)*10)] focus-within:ring-2 focus-within:ring-now">
            <Icon name="search" color={token("weak")} size={14} />
            <Input
              testID="skill-search"
              autoFocus
              accessibilityLabel={WORDS.findSkill}
              placeholder={WORDS.findSkill}
              value={query()}
              onChange={({ value }) => {
                query.set(value);
                active.set(0);
              }}
              onSubmit={() => choose(untracked(active))}
              class="flex-1 text-(length:--fs-ui-13) text-ink placeholder:text-weak"
            />
          </View>
        ) : null
      }
      <Text class={HEADING}>{WORDS.skills}</Text>
      {() =>
        shown().length === 0 ? (
          <Nothing testID="skills-empty" />
        ) : (
          <Scroll testID="skill-rows" class="max-h-[calc(var(--u)*252)] min-h-[calc(var(--u)*34)] shrink">
            <View role="listbox" accessibilityLabel={WORDS.skills} class="gap-[calc(var(--u)*2)]">
              {shown().map((skill, at) => (
                <BaseButton
                  testID={`skill-row:${skill.name}`}
                  ref={(el: ViewRef) => rows.set(at, el)}
                  role="option"
                  focusable={false}
                  accessibilityState={{ selected: active() === at }}
                  onPress={() => choose(at)}
                  style={FILL}
                  class={`w-full shrink-0 flex-row gap-[calc(var(--u)*10)] rounded-(--radius-10) px-[calc(var(--u)*10)] py-[calc(var(--u)*6)] ${active() === at ? "bg-fill" : ""}`}
                >
                  <View class="h-[18px] shrink-0 justify-center">
                    <Icon name="spark" color={token("weak")} size={14} />
                  </View>
                  <View class="min-w-0 flex-1">
                    <Text class="text-(length:--fs-ui-13) leading-[18px] font-medium text-ink line-clamp-1">{skill.name}</Text>
                    {skill.description === undefined ? null : (
                      <Text testID={`skill-description:${skill.name}`} class="text-xs leading-4 text-weak line-clamp-2">
                        {skill.description}
                      </Text>
                    )}
                  </View>
                </BaseButton>
              ))}
            </View>
          </Scroll>
        )
      }
      <View class={`${PART} min-h-0 shrink`}>
        <Text class={HEADING}>{WORDS.toolServers}</Text>
        <Scroll testID="tool-server-rows" class="min-h-[calc(var(--u)*32)] shrink">
        {() => {
          firstServer = undefined;
          const servers = tools().toolServers;
          if (servers.length === 0) return <Nothing testID="tool-servers-empty" />;
          return servers.map((server, at) => (
            <BaseButton
              testID={`tool-server:${server.name}`}
              ref={(el: ViewRef) => {
                if (at === 0) firstServer = el;
              }}
              accessibilityLabel={WORDS.joined([server.name, serverStateWord(server.state)])}
              onPress={() => manage("servers")}
              style={FILL}
              class={`${ROW} gap-[calc(var(--u)*10)] pr-[calc(var(--u)*6)] pl-[calc(var(--u)*10)]`}
            >
              <Text class="min-w-0 flex-1 text-(length:--fs-ui-13) text-ink line-clamp-1">{server.name}</Text>
              <View class="shrink-0 flex-row items-center gap-[calc(var(--u)*6)]">
                {server.state === "waiting" ? <View testID={`tool-server-dot:${server.name}`} class="size-1.5 rounded-full bg-warn" /> : null}
                <Text testID={`tool-server-state:${server.name}`} class={`text-xs ${server.state === "waiting" ? "text-warn" : server.state === "on" ? "text-mid" : "text-weak"}`}>
                  {serverStateWord(server.state)}
                </Text>
              </View>
              <Icon name="right" color={token("weak")} size={14} />
            </BaseButton>
          ));
        }}
        </Scroll>
      </View>
      <View class={`${PART} shrink-0`}>
        <BaseButton
          testID="manage-skills"
          ref={(el: ViewRef) => {
            manageRow = el;
          }}
          onPress={() => manage("skills")}
          style={FILL}
          class={`${ROW} gap-[calc(var(--u)*8)] px-[calc(var(--u)*10)]`}
        >
          <Icon name="gear" color={token("mid")} size={14} />
          <Text class="text-(length:--fs-ui-13) font-medium text-mid">{WORDS.manageSkills}</Text>
        </BaseButton>
      </View>
    </View>
  );
  const popupStyle = () => {
    const room = props.room();
    return [...popupMotion("top", "start").popupStyle, room === undefined ? {} : { maxHeight: room }];
  };
  return (
    <Popover
      placement="top"
      align="start"
      offset={8}
      anchor={props.anchor() ?? null}
      open={props.open()}
      onOpenChange={({ open, reason }) => change(open, reason)}
      onOpen={() => {
        next = undefined;
        // With no search field the keyboard starts on the first row that takes it.
        if (!untracked(searching)) (firstServer ?? manageRow)?.focus();
      }}
      onClose={() => {
        if (next === "field") props.onChosen();
        else if (next === "button") trigger?.focus();
        next = undefined;
      }}
      popupClass="w-[360px] rounded-(--radius-16) bg-menu p-[calc(var(--u)*6)]"
      popupStyle={popupStyle()}
      popupStartingStyle={popupMotion("top", "start").popupStartingStyle}
      popupEndingStyle={popupMotion("top", "start").popupEndingStyle}
      trigger={
        <BaseButton
          testID="skills-menu"
          ref={(el: ViewRef) => {
            trigger = el;
          }}
          accessibilityLabel={WORDS.skills}
          style={FILL}
          class={`size-8 shrink-0 items-center justify-center rounded-full hover:bg-fill focus-visible:ring-2 focus-visible:ring-now ${props.open() ? "bg-fill" : ""}`}
        >
          <Icon name="spark" color={token("mid")} />
        </BaseButton>
      }
    >
      {content}
    </Popover>
  );
}
