// A group of the sidebar (board SidebarTree): a heading with its icon, its name and a 12px arrow, and under it, while
// open, the items with a branch line from the heading's icon into each. Bots and Projects are the two; the 72px sidebar
// draws neither (it shows every item as before, in App.tsx). Sizes that the interface scale multiplies are written with
// `--u`, so the line, drawn on a 32 by 31 grid per item, grows with the rows it joins.
import { Image, signal, Text, token, View } from "nsh";
import { FILL } from "./motion";
import { Button as BaseButton } from "nsh/base";
import type { JSX, ViewRef } from "nsh/types";
import { svgColor, type IconName } from "../src/logic/icons";
import { branchColor, branchSvg, headingOn, leadSvg, type GroupKey } from "../src/logic/sidegroups";
import { WORDS } from "../src/logic/words";
import { Icon } from "./ui";

export interface GroupItem {
  readonly testID: string;
  readonly label: string;
  /** It is the open page. */
  readonly on: boolean;
  readonly onPress: () => void;
  /** Something of it waits for the person: a dot after its name, said as "waiting for you". */
  readonly dot?: boolean;
  /** A picture before its name; null while there is none to draw. */
  readonly picture?: () => JSX.Element | null;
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

function Item(props: { readonly item: GroupItem; readonly last: boolean }) {
  const { item } = props;
  return (
    <View class={`relative ${props.last ? "" : "pb-[calc(var(--u)*1)]"}`}>
      <Branch id={item.testID} last={props.last} />
      <View class="ml-[calc(var(--u)*22)] pl-[calc(var(--u)*10)]">
        <BaseButton
          testID={item.testID}
          accessibilityLabel={item.dot === true ? WORDS.joined([item.label, WORDS.waitingForYou]) : item.label}
          selected={item.on}
          onPress={item.onPress}
          style={FILL} class={`h-[calc(var(--u)*30)] w-full flex-row items-center gap-[calc(var(--u)*6)] rounded-(--radius-8) pr-[calc(var(--u)*10)] pl-[calc(var(--u)*8)] focus-visible:ring-2 focus-visible:ring-now ${item.on ? "bg-hov" : "hover:bg-hov"}`}
        >
          {() => {
            const picture = item.picture?.() ?? null;
            // 8 to the name (board PixelGameApp): the row's gap is 6.
            return picture === null ? null : <View class="mr-[calc(var(--u)*2)] shrink-0">{picture}</View>;
          }}
          <Text class={`line-clamp-1 flex-1 text-(length:--fs-ui-13) ${item.on ? "font-medium text-ink" : "text-weak"}`}>{item.label}</Text>
          {item.dot === true ? <View testID={`dot:${item.testID}`} class="size-1.5 shrink-0 rounded-full bg-now" /> : null}
        </BaseButton>
      </View>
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

/** A page the heading's word opens; the arrow beside it then folds the group alone. */
export interface GroupPage {
  /** It is the open page. */
  readonly on: boolean;
  readonly onPress: () => void;
}

/**
 * The group: `open` says whether its items show, `onToggle` is a click, Return or Space on the heading. A closed group
 * draws no item, so none is in the Tab order, and the heading takes the current item's look while the open page is one
 * of them. `add` is the plus at the right of the heading, there also when the group is closed or has no item. With a
 * `page`, the heading is two buttons: the word opens it and the arrow folds.
 */
export function SidebarGroup(props: {
  readonly group: GroupKey;
  readonly label: string;
  readonly icon: IconName;
  readonly open: () => boolean;
  readonly onToggle: () => void;
  readonly items: () => readonly GroupItem[];
  readonly add?: GroupAdd;
  readonly page?: () => GroupPage | undefined;
}): JSX.Element {
  let heading: ViewRef | undefined;
  // Whether the keyboard focus is on one of the items: closing the group takes the items away, and the focus goes to the heading.
  let inside = false;
  const on = (): boolean => props.page?.()?.on === true || headingOn(props.open(), props.items().some((item) => item.on));
  const toggle = (): void => {
    if (props.open() && inside) heading?.focus();
    props.onToggle();
  };
  return (
    <View testID={`group:${props.group}`}>
      <View class="mt-[calc(var(--u)*16)] h-[calc(var(--u)*30)] flex-row items-center pr-[calc(var(--u)*4)]">
        {() => {
          const page = props.page?.();
          if (page !== undefined) {
            return (
              <View testID={`group-row:${props.group}`} style={FILL} class={`h-full min-w-0 flex-1 flex-row items-center rounded-(--radius-8) ${on() ? "bg-hov" : "hover:bg-hov"}`}>
                <BaseButton
                  testID={`group-heading:${props.group}`}
                  accessibilityLabel={props.label}
                  selected={page.on}
                  onPress={page.onPress}
                  class="h-full flex-row items-center gap-[calc(var(--u)*10)] rounded-(--radius-8) pr-[calc(var(--u)*5)] pl-[calc(var(--u)*10)] focus-visible:ring-2 focus-visible:ring-now"
                >
                  <Icon name={props.icon} color={token(on() ? "ink" : "weak")} />
                  <Text class={`text-(length:--fs-ui-13) ${on() ? "font-medium text-ink" : "text-weak"}`}>{props.label}</Text>
                </BaseButton>
                <BaseButton
                  testID={`group-arrow:${props.group}`}
                  ref={(el: ViewRef) => {
                    heading = el;
                  }}
                  accessibilityLabel={props.label}
                  expanded={props.open()}
                  onPress={toggle}
                  style={FILL}
                  class="h-full items-center justify-center rounded-(--radius-8) px-[calc(var(--u)*5)] hover:bg-hov focus-visible:ring-2 focus-visible:ring-now"
                >
                  <Icon name={props.open() ? "down" : "right"} color={token("weak")} size={12} />
                </BaseButton>
                {/* The rest of the row is the word's too, for the pointer alone. */}
                <BaseButton testID={`group-rest:${props.group}`} focusable={false} importantForAccessibility="no-hide-descendants" onPress={page.onPress} class="h-full flex-1" />
              </View>
            );
          }
          return (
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
          );
        }}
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
