// The rules of motion, in one place (desktop/design/README.md, "Motion", and the board `Motion`; the owner approved
// them on 2026-12-20). Every duration and curve of the desktop app is here and nowhere else: a view takes what
// `motionRules` gives and writes no number of its own. The same function decides what reduced motion gives, from the
// system's setting as nsh tells it (`reduceMotion()` in app/motion.ts reads it, also when it changes while the app runs).
//
// What nsh runs natively takes these: `transition*` styles (the fill, the popups), `View.animateLayout` (open and
// close), the indicator of `Tabs` (the chosen pill: its own spring, 280 ms and damping 0.85, at once with reduced motion; the app cannot set it), `createMotion` (the fades), `Animated.keyframes` (the pulse). Nothing here is a timer or a frame loop.

/** A cubic curve as CSS writes it. */
export type Bezier = readonly [number, number, number, number];

/** The numbers of the table. Milliseconds unless the name says otherwise. */
export const MOTION_MS = {
  /** Hover and press fill, colour only. */
  fill: 120,
  /** Open and close: the height. */
  open: 220,
  /** Open and close: the content fades in. */
  openFade: 120,
  /** A menu and a popover come in and go out. */
  popupIn: 140,
  popupOut: 100,
  /** A dialog comes in (as a menu does); its scrim only fades, as long. */
  dialogIn: 180,
  dialogOut: 100,
  /** The steps strip under the toolbar fades in. */
  strip: 120,
  /** The check after a copy comes in, and stays. */
  copyIn: 120,
  copyStays: 1000,
  /** The check after a copy goes out. */
  copyOut: 100,
  /** The button that jumps to the end of a list comes in (from 4 below) and goes out. */
  jumpIn: 150,
  jumpOut: 100,
  /** A running step and the working dot: a round. */
  pulse: 1600,
  /** One turn of the four frames of a person in a pixel room, and of its machine desk (owner, 2026-12-24). */
  roomPerson: 800,
  roomMachine: 1600,
} as const;

/** The height's curve: cubic-bezier(.2,.8,.2,1). */
export const OPEN_CURVE: Bezier = [0.2, 0.8, 0.2, 1];
/** A menu or a popover starts this large (scale 0.97 to 1). */
export const POPUP_SCALE = 0.97;
/** The button that jumps to the end rises this far as it comes. */
export const JUMP_RISE = 4;
/** The pulse goes from full opacity to this and back. */
export const PULSE_LOW = 0.4;

/** What a change of layout animates (`View.animateLayout`'s phase). */
export interface LayoutPhase {
  readonly type: "spring" | "bezier";
  readonly duration: number;
  readonly springDamping?: number;
  readonly bezier?: [number, number, number, number];
}

/** The style of a fill that changes colour on hover or press (`transition*` of a view): colour only. */
export interface FillStyle {
  readonly transitionProperty: "background-color";
  readonly transitionDuration: number;
  readonly transitionTimingFunction: "ease-out";
}

/** What a menu, a popover or a dialog is given: the style it has and the two it comes in and goes out from. */
export interface PopupStyles {
  readonly popupStyle: {
    readonly transitionProperty: "opacity, transform";
    readonly transitionDuration: number;
    readonly transitionTimingFunction: "ease-out";
    readonly transformOrigin: string;
  };
  readonly popupStartingStyle: { readonly opacity: 0; readonly transform?: [{ scale: number }] };
  readonly popupEndingStyle: { readonly opacity: 0; readonly transitionDuration: number; readonly transform?: [{ scale: number }] };
}

/** Where a popup grows from: the corner of the anchor it stands at. */
export type PopupSide = "top" | "bottom" | "left" | "right";
export type PopupAlign = "start" | "center" | "end";

/** The point a popup grows from, as CSS `transform-origin` words: the edge that touches its anchor, along the anchor's alignment. */
export function popupOrigin(side: PopupSide = "bottom", align: PopupAlign = "start"): string {
  const across = align === "start" ? "left" : align === "end" ? "right" : "center";
  if (side === "bottom") return `top ${across}`;
  if (side === "top") return `bottom ${across}`;
  const down = align === "start" ? "top" : align === "end" ? "bottom" : "center";
  return `${down} ${side === "right" ? "left" : "right"}`;
}

export interface PopupRule {
  readonly inMs: number;
  readonly outMs: number;
  /** The scale it starts at; 1 when only the fade is left (reduced motion). */
  readonly scale: number;
}

/** The styles of a popup of this rule, growing from `origin`. */
export function popupStyles(rule: PopupRule, origin: string): PopupStyles {
  const grows = rule.scale !== 1;
  return {
    popupStyle: { transitionProperty: "opacity, transform", transitionDuration: rule.inMs, transitionTimingFunction: "ease-out", transformOrigin: origin },
    popupStartingStyle: grows ? { opacity: 0, transform: [{ scale: rule.scale }] } : { opacity: 0 },
    popupEndingStyle: grows ? { opacity: 0, transitionDuration: rule.outMs, transform: [{ scale: rule.scale }] } : { opacity: 0, transitionDuration: rule.outMs },
  };
}

/** The frames of a popup that is a view of its own (the list of commands): in and out as a menu's, from the same scale. */
export interface PopupFrames {
  readonly enter: { readonly keyframes: { readonly opacity: readonly number[]; readonly scale?: readonly number[] }; readonly duration: number; readonly easing: "easeOut" };
  readonly leave: { readonly keyframes: { readonly opacity: readonly number[]; readonly scale?: readonly number[] }; readonly duration: number; readonly easing: "easeOut" };
}

export function popupFrames(rule: PopupRule): PopupFrames {
  const grows = rule.scale !== 1;
  return {
    enter: { keyframes: grows ? { opacity: [0, 1], scale: [rule.scale, 1] } : { opacity: [0, 1] }, duration: rule.inMs, easing: "easeOut" },
    leave: { keyframes: grows ? { opacity: [1, 0], scale: [1, rule.scale] } : { opacity: [1, 0] }, duration: rule.outMs, easing: "easeOut" },
  };
}

export interface MotionRules {
  /** The system asks for less motion. */
  readonly reduced: boolean;
  /** Hover and press fill; `undefined`: it changes at once. With reduced motion nsh runs no CSS transition (nsh-core's transition.rs), so the table's "same" is not what the app does: the fill changes at once. The views keep `FILL` as their style and nsh ignores it. */
  readonly fill: FillStyle | undefined;
  /** Open and close: the height, and the fade of the content; `undefined`: at once. */
  readonly open: { readonly layout: LayoutPhase; readonly fadeMs: number } | undefined;
  /** A menu and a popover; with reduced motion nsh closes a popup at once (nsh-base's popup.rs) and runs no transition, so they come and go at once (0 ms), not with the fade alone the table says. */
  readonly menu: PopupRule;
  /** A dialog: as a menu (at once with reduced motion, as a menu does; so does its scrim). */
  readonly dialog: PopupRule & { readonly scrimMs: number };
  /** The curve of every fade that comes in (the content of an opened block, the strip, the check): ease-out, with reduced motion too (those fades are then 0 ms or absent). */
  readonly fadeEasing: "easeOut";
  /** The strip under the toolbar fades in; 0: at once. */
  readonly strip: { readonly fadeMs: number };
  /** The button that jumps to the end: a fade and a rise of this many points in, a fade out; `undefined`: it comes and goes at once. */
  readonly jump: { readonly inMs: number; readonly outMs: number; readonly rise: number } | undefined;
  /** The check after a copy: the same with reduced motion. */
  readonly copy: { readonly inMs: number; readonly staysMs: number; readonly outMs: number };
  /** The running pulse; `undefined`: still. */
  readonly pulse: { readonly ms: number; readonly keyframes: [number, number, number]; readonly easing: "easeInOut" } | undefined;
  /** A change of page has no movement, with reduced motion too. */
  readonly page: "none";
  /** The pixel room's four frames; `undefined`: the first frame stands still. */
  readonly sprite: { readonly personMs: number; readonly machineMs: number; readonly frames: 4 } | undefined;
}

/** The fill's style: it does not depend on reduced motion. */
export const FILL_STYLE: FillStyle = { transitionProperty: "background-color", transitionDuration: MOTION_MS.fill, transitionTimingFunction: "ease-out" };

const AT_ONCE: PopupRule = { inMs: 0, outMs: 0, scale: 1 };

/** The rules for `reduced` (the system's setting). */
export function motionRules(reduced: boolean): MotionRules {
  return {
    reduced,
    fill: reduced ? undefined : FILL_STYLE,
    open: reduced ? undefined : { layout: { type: "bezier", duration: MOTION_MS.open, bezier: [OPEN_CURVE[0], OPEN_CURVE[1], OPEN_CURVE[2], OPEN_CURVE[3]] }, fadeMs: MOTION_MS.openFade },
    menu: reduced ? AT_ONCE : { inMs: MOTION_MS.popupIn, outMs: MOTION_MS.popupOut, scale: POPUP_SCALE },
    dialog: reduced ? { ...AT_ONCE, scrimMs: 0 } : { inMs: MOTION_MS.dialogIn, outMs: MOTION_MS.dialogOut, scale: POPUP_SCALE, scrimMs: MOTION_MS.dialogIn },
    fadeEasing: "easeOut",
    strip: { fadeMs: reduced ? 0 : MOTION_MS.strip },
    jump: reduced ? undefined : { inMs: MOTION_MS.jumpIn, outMs: MOTION_MS.jumpOut, rise: JUMP_RISE },
    copy: { inMs: MOTION_MS.copyIn, staysMs: MOTION_MS.copyStays, outMs: MOTION_MS.copyOut },
    pulse: reduced ? undefined : { ms: MOTION_MS.pulse, keyframes: [1, PULSE_LOW, 1], easing: "easeInOut" },
    page: "none",
    sprite: reduced ? undefined : { personMs: MOTION_MS.roomPerson, machineMs: MOTION_MS.roomMachine, frames: 4 },
  };
}

/** What starts a change on the screen. */
export type Cause = "person" | "event" | "scroll" | "message";

/**
 * Only a person's action starts a movement; a change that an event, a scroll step or a new message brings is drawn at once, so a
 * list of tasks or a long chat that is read again, scrolled or written to moves nothing. (The running pulse is not started by a cause: it
 * runs while something runs.)
 */
export function startsMovement(cause: Cause): boolean {
  return cause === "person";
}

/**
 * Whether an opening or closing of rows above what a person reads in a scrolled page moves: the page is scrolled by the rows' whole
 * height at once to keep the place (the page's own correction), so a movement of the height would show the place jumping. At the top
 * of the page nothing is corrected and the height moves.
 */
export function movesHeight(scrollOffset: number): boolean {
  return scrollOffset <= 0;
}
