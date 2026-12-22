// What both apps' views hold of the button that jumps to the end of a list: the state of ../src/logic/jump.ts as
// signals (how the button comes and goes is ./motion.ts's `jumpPresence`). The buttons themselves are ./jump.tsx and
// ../../ios/app/jump.tsx.
import { computed, signal, untracked } from "nsh";
import type { ScrollEvent } from "nsh/types";
import { distanceToEnd, JUMP_START, jumpArrived, jumpDot, jumpOpened, jumpPlaced, jumpPressed, jumpRemade, jumpReplaced, jumpShown, type JumpState, type Newest, type Place } from "../src/logic/jump";

export interface Jumping {
  readonly shown: () => boolean;
  readonly dot: () => boolean;
  /** Whether the person's own scroll or press brought about what is so now (read once, as the button comes or goes). */
  readonly byPerson: () => boolean;
  /** The person opened something in the list. */
  readonly opened: () => void;
  /** How far the end is below the view, as last told: read once, where the person leaves a place. */
  readonly distance: () => number;
  readonly scrolled: (event: ScrollEvent) => void;
  readonly placed: (place: Place) => void;
  readonly arrived: (newest: Newest) => void;
  /** The page shows something else now: `newest` is where it starts from. */
  readonly replaced: (newest: Newest) => void;
  /** The list was made again; `restored`: it goes back to a place rather than opening at its end. */
  readonly remade: (restored: boolean) => void;
  /** Goes to the end: `scroll` moves the list there. */
  readonly press: (scroll: () => void) => void;
}

export function jumping(): Jumping {
  const state = signal<JumpState>(JUMP_START);
  const change = (next: (now: JumpState) => JumpState): void => untracked(() => state.update(next));
  return {
    shown: computed(() => jumpShown(state())),
    dot: computed(() => jumpDot(state())),
    byPerson: () => untracked(() => state().byPerson),
    opened: () => change(jumpOpened),
    distance: () => untracked(() => distanceToEnd(state())),
    scrolled: ({ offset, size, contentSize }) => change((now) => jumpPlaced(now, { offset: offset.y, viewport: size.height, content: contentSize.height })),
    placed: (place) => change((now) => jumpPlaced(now, place)),
    arrived: (newest) => change((now) => jumpArrived(now, newest)),
    replaced: (newest) => change((now) => jumpReplaced(now, newest)),
    remade: (restored) => change((now) => jumpRemade(now, restored)),
    press: (scroll) => {
      scroll();
      change(jumpPressed);
    },
  };
}
