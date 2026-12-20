// The views' side of the rules of motion (../src/logic/motion.ts, which holds every duration and curve): it reads the
// system's setting as nsh tells it, so the rules follow it also when it changes while the app runs, and it hands the rules
// to what nsh runs natively. No view writes a number of its own; none of this is a timer or a frame loop, so an idle app
// runs nothing.
import { computed, createAnimatedValue, effect, reduceMotion, signal, untracked, type AnimatedValue } from "nsh";
import type { ViewRef } from "nsh/types";
import {
  FILL_STYLE,
  motionRules,
  movesHeight,
  popupOrigin,
  popupStyles,
  startsMovement,
  type Cause,
  type MotionRules,
  type PopupAlign,
  type PopupSide,
} from "../src/logic/motion";
import { shadow } from "./raised";

/** The rules now: the system's setting, read where nsh keeps it (it is a signal, so a view that reads it follows a change). */
const current = computed((): MotionRules => motionRules(reduceMotion()));
export const rules = (): MotionRules => current();

/** The movements this app started, by name, for the tests to count (as `builds` counts what is drawn). */
export const started: string[] = [];

/** Hover and press fill: the colour only, the same with reduced motion. */
export const FILL = FILL_STYLE;

/** The styles of a menu or a popover that comes in and goes out, from the corner of its anchor, with the pop shadow. */
export function popupMotion(side?: PopupSide, align?: PopupAlign) {
  const styles = popupStyles(rules().menu, popupOrigin(side, align));
  return { ...styles, popupStyle: [{ boxShadow: shadow("pop") }, styles.popupStyle] };
}

/** What a chosen pill that moves does: the frame it changes in this turn slides on a spring. Returns whether it moved. */
export function slide(view: ViewRef | undefined, cause: Cause = "person"): boolean {
  const phase = rules().pill;
  if (view === undefined || phase === undefined || !startsMovement(cause)) return false;
  view.animateLayout(phase);
  started.push("pill");
  return true;
}

// The block a person just opened, so that its content fades in once, as it is made; a block made again (a row of a list that comes
// back into view) is not that block, and shows at once.
let fresh: string | undefined;

/**
 * What an opening or closing does: the frames this turn changes move (the height, and what the change pushes). `key` names the block and
 * `opening` says whether it opens; `scrollOffset` is where the page is scrolled to, for a page that keeps its place by scrolling.
 * Returns whether it moved; call it before the change, in the person's own press.
 */
export function openClose(view: ViewRef | undefined, key: string, opening: boolean, scrollOffset = 0, cause: Cause = "person"): boolean {
  fresh = undefined;
  const rule = rules().open;
  if (view === undefined || rule === undefined || !startsMovement(cause) || !movesHeight(scrollOffset)) return false;
  view.animateLayout(rule.layout);
  started.push(opening ? "open" : "close");
  if (opening) fresh = key;
  return true;
}

/** The content of the block `key`, made now: it fades in when a person just opened it (`openClose`), once. */
export function revealed(key: string): ReturnType<typeof fadeIn> {
  if (fresh !== key) return undefined;
  fresh = undefined;
  return fadeIn("content", rules().open?.fadeMs ?? 0);
}

/**
 * The motion of a view that stays in the tree and fades in each time `shown` turns on (the check after a copy, which is made again
 * when its width is known and must not fade twice). Nothing runs while it is off or at rest.
 */
export function fadeWhen(name: string, ms: number, shown: () => boolean): { readonly style: () => { readonly opacity: AnimatedValue } | undefined } {
  // The one animated value is made at the first fade, so a list of rows holds none until a copy.
  let value: AnimatedValue | undefined;
  const made = signal(false);
  let was = false;
  effect(() => {
    const on = shown();
    if (on && !was && ms > 0) {
      started.push(name);
      untracked(() => {
        if (value === undefined) {
          value = createAnimatedValue(0);
          made.set(true);
        } else value.set(0);
        void value.timing(1, { duration: ms, easing: rules().fadeEasing });
      });
    }
    was = on;
  });
  return { style: () => (made() && value !== undefined ? { opacity: value } : undefined) };
}

/** The fade of a view that is made now: one animated value for its opacity (not a motion with nine); `undefined` when it shows at once (0 ms). */
export function fadeIn(name: string, ms: number): { readonly style: { readonly opacity: AnimatedValue } } | undefined {
  if (ms <= 0) return undefined;
  const opacity = createAnimatedValue(0);
  started.push(name);
  void opacity.timing(1, { duration: ms, easing: rules().fadeEasing });
  return { style: { opacity } };
}
