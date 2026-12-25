// The views' side of the rules of motion (../src/logic/motion.ts, which holds every duration and curve): it reads the
// system's setting as nsh tells it, so the rules follow it also when it changes while the app runs, and it hands the rules
// to what nsh runs natively. No view writes a number of its own; none of this is a timer or a frame loop, so an idle app
// runs nothing.
import { Animated, computed, createAnimatedValue, Easing, effect, lifecycle, reduceMotion, signal, untracked, type AnimatedValue } from "nsh";
import type { ViewRef } from "nsh/types";
import {
  FILL_STYLE,
  motionRules,
  movesHeight,
  popupFrames,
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

/** Hover and press fill: the colour only. Views always pass this style; under reduced motion nsh ignores transitions, so the fill then changes at once (`motionRules(true).fill` is `undefined`). */
export const FILL = FILL_STYLE;

/** The styles of a menu or a popover that comes in and goes out, from the corner of its anchor, with the pop shadow; `maxHeight` limits it. */
export function popupMotion(side?: PopupSide, align?: PopupAlign, maxHeight?: number) {
  const styles = popupStyles(rules().menu, popupOrigin(side, align));
  const popup = { ...styles, popupStyle: [{ boxShadow: shadow("pop") }, styles.popupStyle] };
  return maxHeight === undefined ? popup : { ...popup, popupStyle: [...popup.popupStyle, { maxHeight }] };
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
export function fadeWhen(
  name: string,
  ms: number,
  shown: () => boolean,
  outMs = 0,
): { readonly style: () => { readonly opacity: AnimatedValue } | undefined; readonly present: () => boolean } {
  // The one animated value is made at the first fade, so a list of rows holds none until a copy.
  let value: AnimatedValue | undefined;
  const made = signal(false);
  // The view is there while it is shown and while it fades out (`outMs`): then it is let go, once, when the fade has finished.
  // A view made while it is already shown (a row built again within the second of a copy) stands at full opacity: no fade comes in again.
  const present = signal(untracked(shown));
  let was = untracked(shown);
  effect(() => {
    const on = shown();
    if (on && !was && ms > 0) {
      started.push(name);
      untracked(() => {
        const leaving = present();
        present.set(true);
        if (value === undefined) {
          value = createAnimatedValue(0);
          made.set(true);
        } else if (!leaving) value.set(0);
        void value.timing(1, { duration: ms, easing: rules().fadeEasing });
      });
    } else if (!on && was && outMs > 0) {
      started.push(`${name}-out`);
      if (value === undefined) {
        value = createAnimatedValue(1);
        made.set(true);
      }
      const fading = value;
      void fading.timing(0, { duration: outMs, easing: rules().fadeEasing }).then((end) => {
        if (end.finished && !untracked(shown)) present.set(false);
      });
    } else if (!on && !was) {
      untracked(() => present.set(false));
    }
    was = on;
  });
  return { style: () => (made() && value !== undefined ? { opacity: value } : undefined), present: () => present() };
}

/** What ends a movement out: the thing is taken away, unless it came back meanwhile. */
function whenGone(shown: () => boolean, present: { set(value: boolean): void }, going: { set(value: boolean): void }) {
  return (end: { readonly finished: boolean }): void => {
    if (!end.finished || untracked(shown)) return;
    present.set(false);
    going.set(false);
  };
}

/**
 * The presence of a view of its own that comes and goes like a menu (the list of commands over the message field): it is made while
 * `shown` and while it goes, comes in on the menu's rule (fade and scale .97 to 1, 140 ms) and goes out on its own (100 ms), and takes
 * no press while it goes. With reduced motion it comes and goes at once. A new coming while it goes starts from where it is.
 */
export function popupPresence(shown: () => boolean): { readonly present: () => boolean; readonly style: () => Record<string, unknown> } {
  // Two animated values, each timed from where it is: a coming while the list goes starts from the opacity and scale it has then.
  const opacity = createAnimatedValue(0);
  const scale = createAnimatedValue(rules().menu.scale);
  const present = signal(false);
  const going = signal(false);
  const gone = whenGone(shown, present, going);
  // Memoized: rows that change (what is typed narrows them, the skills arrive) do not bring the list in again.
  const wanted = computed(shown);
  const play = (frames: ReturnType<typeof popupFrames>["enter"]): Promise<{ finished: boolean }> => {
    const to = (list: readonly number[] | undefined, rest: number): number => list?.at(-1) ?? rest;
    const options = { duration: frames.duration, easing: frames.easing } as const;
    void scale.timing(to(frames.keyframes.scale, 1), options);
    return opacity.timing(to(frames.keyframes.opacity, 1), options);
  };
  effect(() => {
    const on = wanted();
    untracked(() => {
      const rule = rules();
      if (on) {
        const wasGoing = going();
        going.set(false);
        present.set(true);
        if (rule.reduced) {
          opacity.set(1);
          scale.set(1);
          return;
        }
        if (!wasGoing) {
          opacity.set(0);
          scale.set(rule.menu.scale);
        }
        started.push("popup-in");
        void play(popupFrames(rule.menu).enter);
      } else if (untracked(present)) {
        if (rule.reduced) {
          present.set(false);
          return;
        }
        going.set(true);
        started.push("popup-out");
        void play(popupFrames(rule.menu).leave).then(gone);
      }
    });
  });
  return {
    present: () => present(),
    style: () => ({ opacity, transform: [{ scaleX: scale }, { scaleY: scale }], transformOrigin: popupOrigin("top", "start"), ...(going() ? { pointerEvents: "none" } : {}) }),
  };
}

/**
 * The presence of the button: it is made while `shown` and while it goes. It comes in by a fade and a rise and goes out
 * by a fade, taking no press as it goes, when the person's own scroll or press brings that about (`byPerson`); else,
 * and with reduced motion, it comes and goes at once.
 */
export function jumpPresence(
  shown: () => boolean,
  byPerson: () => boolean,
): {
  readonly present: () => boolean;
  readonly style: () => { readonly opacity: AnimatedValue; readonly transform: [{ readonly translateY: AnimatedValue }]; readonly pointerEvents?: "none" };
} {
  const opacity = createAnimatedValue(0);
  const rise = createAnimatedValue(0);
  const present = signal(false);
  const going = signal(false);
  const gone = whenGone(shown, present, going);
  effect(() => {
    const on = shown();
    untracked(() => {
      const rule = rules().jump;
      if (on) {
        const coming = !present() || going();
        going.set(false);
        if (!coming) return;
        if (rule === undefined || !byPerson()) {
          opacity.set(1);
          rise.set(0);
          present.set(true);
          return;
        }
        if (!present()) {
          opacity.set(0);
          rise.set(rule.rise);
          started.push("jump-in");
        }
        present.set(true);
        void opacity.timing(1, { duration: rule.inMs, easing: rules().fadeEasing });
        void rise.timing(0, { duration: rule.inMs, easing: rules().fadeEasing });
      } else if (present()) {
        if (rule === undefined || !byPerson()) {
          present.set(false);
          going.set(false);
          return;
        }
        going.set(true);
        started.push("jump-out");
        void opacity.timing(0, { duration: rule.outMs, easing: rules().fadeEasing }).then(gone);
      }
    });
  });
  return {
    present: () => present(),
    style: () => ({ opacity, transform: [{ translateY: rise }], ...(going() ? { pointerEvents: "none" as const } : {}) }),
  };
}

/** The fade of a view that is made now: one animated value for its opacity (not a motion with nine); `undefined` when it shows at once (0 ms). */
export function fadeIn(name: string, ms: number): { readonly style: { readonly opacity: AnimatedValue } } | undefined {
  if (ms <= 0) return undefined;
  const opacity = createAnimatedValue(0);
  started.push(name);
  void opacity.timing(1, { duration: ms, easing: rules().fadeEasing });
  return { style: { opacity } };
}

/** The strips of frames that turn now, for the tests to count. */
export const turning = new Set<AnimatedValue>();

/**
 * The place of a strip of frames of the pixel room, each `width` wide: a native keyframe loop that jumps from frame to
 * frame, while the app is seen, the rules let it move and `moving` says so (a room out of view stands); else it stands
 * at the first frame.
 */
export function frameShift(width: number, of: "person" | "machine", moving: () => boolean = () => true): AnimatedValue {
  const x = createAnimatedValue(0);
  effect(() => {
    const rule = rules().sprite;
    if (rule === undefined || lifecycle() === "background" || !moving()) return undefined;
    const animation = Animated.keyframes(x, {
      keyframes: [0, -width * rule.frames],
      duration: of === "machine" ? rule.machineMs : rule.personMs,
      easing: Easing.steps(rule.frames),
      iterations: "infinite",
      // A frame changes a few times a second; the screen's own rate is not needed.
      frameRate: 10,
    });
    void animation.start();
    turning.add(x);
    return () => {
      turning.delete(x);
      animation.reset();
    };
  });
  return x;
}
