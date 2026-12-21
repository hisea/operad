// A group of the sidebar (board SidebarTree): a heading with its icon, its name and a 12px arrow, and under it, while
// open, the items with a branch line from the heading's icon into each. Bots and Projects are the two; the 72px sidebar
// draws neither (it shows every item as before, in App.tsx). Sizes that the interface scale multiplies are written with
// `--u`, so the line, drawn on a 32 by 31 grid per item, grows with the rows it joins.
import { Image, signal, Text, token, View } from "nsh";
import { FILL } from "./motion";
import { Button as BaseButton } from "nsh/base";
import type { JSX, ViewRef } from "nsh/types";
import { svgColor, type IconName } from "../src/logic/icons";
import { branchColor, branchSvg, childBranchSvg, childLeadSvg, headingOn, leadSvg, type GroupKey } from "../src/logic/sidegroups";
import { TelegramMark, TopicMenu, type TopicMenuItem } from "./topics";
import { Icon } from "./ui";

export interface GroupItem {
  readonly testID: string;
  readonly label: string;
  /** It is the open page. */
  readonly on: boolean;
  readonly onPress: () => void;
  /** The plus at the end of the row: New topic, on the bot whose page is open. */
  readonly add?: GroupAdd;
  /** The rows a level under it: the open bot's topics and All topics. */
  readonly children?: readonly ChildItem[];
}

/** A row of the second level. */
export interface ChildItem {
  readonly testID: string;
  readonly label: string;
  readonly on: boolean;
  readonly onPress: () => void;
  /** It came from Telegram: the small paper plane after its name. */
  readonly telegram?: boolean;
  /** Its "⋯" menu, shown under the pointer; none for All topics. */
  readonly menu?: readonly TopicMenuItem[];
}

/** The piece of the branch line for one item, from the grid it is drawn on. */
function Branch(props: { readonly id: string; readonly last: boolean }) {
  return (
    <View class="absolute top-0 left-0">
      {() => (
        <Image
          testID={`branch:${props.id}`}
          src={`data:image/svg+xml,${encodeURIComponent(branchSvg(props.last, svgColor(branchColor(token("ink")))))}`}
          class={`w-[calc(var(--u)*32)] ${props.last ? "h-[calc(var(--u)*30)]" : "h-[calc(var(--u)*31)]"}`}
        />
      )}
    </View>
  );
}

/** The piece of the line for a row of the second level, from the grid it is drawn on (50 wide). */
function ChildBranch(props: { readonly id: string; readonly last: boolean; readonly parentLast: boolean }) {
  const tall = !(props.last && props.parentLast);
  return (
    <View class="absolute top-0 left-0">
      {() => (
        <Image
          testID={`branch:${props.id}`}
          src={`data:image/svg+xml,${encodeURIComponent(childBranchSvg(props.last, props.parentLast, svgColor(branchColor(token("ink")))))}`}
          class={`w-[calc(var(--u)*50)] ${tall ? "h-[calc(var(--u)*31)]" : "h-[calc(var(--u)*30)]"}`}
        />
      )}
    </View>
  );
}

/**
 * A row of the second level (board BotTopicsMain): 50 in, its name, and after it the Telegram mark of a topic that came
 * from Telegram; under the pointer or with the keyboard in it, the "⋯" of its menu stands in the mark's place.
 */
function ChildRow(props: { readonly item: ChildItem; readonly last: boolean; readonly parentLast: boolean }) {
  const { item } = props;
  const near = signal(false);
  const focused = signal(false);
  return (
    <View class={`relative ${props.last ? "" : "pb-[calc(var(--u)*1)]"}`}>
      <ChildBranch id={item.testID} last={props.last} parentLast={props.parentLast} />
      <View
        testID={`row:${item.testID}`}
        style={FILL}
        onMouseEnter={() => near.set(true)}
        onMouseLeave={() => near.set(false)}
        onFocusIn={() => focused.set(true)}
        onFocusOut={() => focused.set(false)}
        class={`ml-[calc(var(--u)*50)] h-[calc(var(--u)*30)] flex-row items-center gap-[calc(var(--u)*6)] rounded-(--radius-8) pr-[calc(var(--u)*4)] ${item.on ? "bg-hov" : "hover:bg-hov"}`}
      >
        <BaseButton
          testID={item.testID}
          accessibilityLabel={item.label}
          selected={item.on}
          onPress={item.onPress}
          style={FILL}
          class={`h-full min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*6)] rounded-(--radius-8) pl-[calc(var(--u)*8)] focus-visible:ring-2 focus-visible:ring-now ${item.on ? "bg-hov" : ""}`}
        >
          <Text class={`line-clamp-1 shrink text-(length:--fs-ui-13) ${item.on ? "font-medium text-ink" : "text-weak"}`}>{item.label}</Text>
          {item.telegram === true && !(item.menu !== undefined && (near() || focused())) ? <TelegramMark testID={`telegram:${item.testID}`} /> : null}
        </BaseButton>
        {item.menu !== undefined && (near() || focused()) ? <TopicMenu testID={`menu:${item.testID}`} row items={item.menu} /> : null}
      </View>
    </View>
  );
}

function Item(props: { readonly item: GroupItem; readonly last: boolean }) {
  const { item } = props;
  const children = item.children ?? [];
  return (
    <View class={`relative ${props.last ? "" : "pb-[calc(var(--u)*1)]"}`}>
      <Branch id={item.testID} last={props.last} />
      <View class="ml-[calc(var(--u)*22)] pl-[calc(var(--u)*10)]">
        <View style={FILL} class={`h-[calc(var(--u)*30)] flex-row items-center rounded-(--radius-8) ${item.on ? "bg-hov" : "hover:bg-hov"}`}>
          <BaseButton
            testID={item.testID}
            accessibilityLabel={item.label}
            selected={item.on}
            onPress={item.onPress}
            style={FILL} class={`h-full min-w-0 flex-1 flex-row items-center rounded-(--radius-8) pr-[calc(var(--u)*10)] pl-[calc(var(--u)*8)] focus-visible:ring-2 focus-visible:ring-now ${item.on ? "bg-hov" : "hover:bg-hov"}`}
          >
            <Text class={`line-clamp-1 flex-1 text-(length:--fs-ui-13) ${item.on || children.length > 0 ? "font-medium text-ink" : "text-weak"}`}>{item.label}</Text>
          </BaseButton>
          {item.add === undefined ? null : (
            <View class="mr-[calc(var(--u)*4)]">
              <AddButton add={item.add} size={14} />
            </View>
          )}
        </View>
      </View>
      {children.length === 0 ? null : (
        <View testID={`children:${item.testID}`} class="relative pt-[calc(var(--u)*1)]">
          <View class="absolute top-0 left-0">
            {() => (
              <Image
                testID={`branch-lead:${item.testID}`}
                src={`data:image/svg+xml,${encodeURIComponent(childLeadSvg(svgColor(branchColor(token("ink")))))}`}
                class="h-[calc(var(--u)*1)] w-[calc(var(--u)*50)]"
              />
            )}
          </View>
          {children.map((child, at) => (
            <ChildRow item={child} last={at === children.length - 1} parentLast={props.last} />
          ))}
        </View>
      )}
    </View>
  );
}

/** The plus at the right of a heading (board SidebarNoBots): 22px, outside the heading's press area, so a click on it does not toggle the group. */
export interface GroupAdd {
  readonly testID: string;
  /** What a screen reader says of it. */
  readonly label: string;
  readonly onPress: () => void;
}

/** The button: weak, and ink on a `hov` fill under the pointer and with the keyboard focus. */
function AddButton(props: { readonly add: GroupAdd; readonly size?: 14 | 15 }) {
  const near = signal(false);
  const focused = signal(false);
  return (
    <BaseButton
      testID={props.add.testID}
      accessibilityLabel={props.add.label}
      onPress={props.add.onPress}
      onMouseEnter={() => near.set(true)}
      onMouseLeave={() => near.set(false)}
      onFocusIn={() => focused.set(true)}
      onFocusOut={() => focused.set(false)}
      style={FILL} class="size-[calc(var(--u)*22)] shrink-0 items-center justify-center rounded-[calc(var(--u)*7)] hover:bg-hov focus-visible:bg-hov focus-visible:ring-2 focus-visible:ring-now"
    >
      <View class={near() || focused() ? "hidden" : ""}>
        <Icon name="plus" color={token("weak")} size={props.size ?? 15} />
      </View>
      <View testID={`${props.add.testID}:ink`} class={near() || focused() ? "" : "hidden"}>
        <Icon name="plus" color={token("ink")} size={props.size ?? 15} />
      </View>
    </BaseButton>
  );
}

/**
 * The group: `open` says whether its items show, `onToggle` is a click, Return or Space on the heading. A closed group
 * draws no item, so none is in the Tab order, and the heading takes the current item's look while the open page is one
 * of them. `add` is the plus at the right of the heading, there also when the group is closed or has no item.
 */
export function SidebarGroup(props: {
  readonly group: GroupKey;
  readonly label: string;
  readonly icon: IconName;
  readonly open: () => boolean;
  readonly onToggle: () => void;
  readonly items: () => readonly GroupItem[];
  readonly add?: GroupAdd;
}): JSX.Element {
  let heading: ViewRef | undefined;
  // Whether the keyboard focus is on one of the items: closing the group takes the items away, and the focus goes to the heading.
  let inside = false;
  const on = (): boolean => headingOn(props.open(), props.items().some((item) => item.on || (item.children ?? []).some((child) => child.on)));
  const toggle = (): void => {
    if (props.open() && inside) heading?.focus();
    props.onToggle();
  };
  return (
    <View testID={`group:${props.group}`}>
      <View class="mt-[calc(var(--u)*16)] h-[calc(var(--u)*30)] flex-row items-center pr-[calc(var(--u)*4)]">
        {() => (
          <BaseButton
            testID={`group-heading:${props.group}`}
            ref={(el: ViewRef) => {
              heading = el;
            }}
            accessibilityLabel={props.label}
            expanded={props.open()}
            onPress={toggle}
            style={FILL} class={`h-full min-w-0 flex-1 flex-row items-center gap-[calc(var(--u)*10)] rounded-(--radius-8) pr-[calc(var(--u)*6)] pl-[calc(var(--u)*10)] focus-visible:ring-2 focus-visible:ring-now ${on() ? "bg-hov" : "hover:bg-hov"}`}
          >
            <Icon name={props.icon} color={token(on() ? "ink" : "weak")} />
            <Text class={`text-(length:--fs-ui-13) ${on() ? "font-medium text-ink" : "text-weak"}`}>{props.label}</Text>
            <Icon name={props.open() ? "down" : "right"} color={token("weak")} size={12} />
          </BaseButton>
        )}
        {props.add === undefined ? null : <AddButton add={props.add} />}
      </View>
      {() => {
        if (!props.open()) return null;
        const items = props.items();
        if (items.length === 0) return null;
        return (
          <View
            testID={`group-items:${props.group}`}
            class="relative mt-[calc(var(--u)*1)]"
            onFocusIn={() => {
              inside = true;
            }}
            onFocusOut={() => {
              inside = false;
            }}
          >
            {/* The 1px between the heading and the first item: the line goes on through it, so it starts at the heading. */}
            <View class="absolute top-[calc(var(--u)*-1)] left-0">
              {() => (
                <Image
                  testID={`branch-lead:${props.group}`}
                  src={`data:image/svg+xml,${encodeURIComponent(leadSvg(svgColor(branchColor(token("ink")))))}`}
                  class="h-[calc(var(--u)*1)] w-[calc(var(--u)*32)]"
                />
              )}
            </View>
            {items.map((item, at) => (
              <Item item={item} last={at === items.length - 1} />
            ))}
          </View>
        );
      }}
    </View>
  );
}
