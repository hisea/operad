// The round button that goes to the end of a chat or a running output, for both apps: whether it is shown and whether
// it wears the dot for something new. The views give it what their list reports (`jumpPlaced`), what stands at the end
// (`jumpArrived`) and the person's press (`jumpPressed`); it holds no view and runs no timer. The boards are
// desktop/design/boards/ChatJump* and ios/design/boards/ChatJump*.

/** Within this of the end a list is at it: it follows new output from there, and nothing below counts as new. */
export const AT_END = 48;

/** What stands at the end of a list, as far as "something new came below" goes. */
export interface Newest {
  /** The newest message, or for a command's output the whole text. */
  readonly key: string;
  /** How many messages there are: a row that goes takes nothing new with it. */
  readonly count: number;
  /** How much of the reply being written there is. */
  readonly size: number;
}

/** Where a list stands: the content offset from its top, the view's height and the content's height. */
export interface Place {
  readonly offset?: number;
  readonly viewport?: number;
  readonly content?: number;
}

export interface JumpState {
  /** Unknown until the list says: a list that was just made stands at its end. */
  readonly offset: number | undefined;
  readonly viewport: number;
  readonly content: number;
  readonly newest: Newest | undefined;
  /** Something new came below since the person left the end. */
  readonly fresh: boolean;
  /** A press opened something while the button was away: it stays away until the person scrolls. */
  readonly held: boolean;
  /** A list that was made again is being put back to a place: that scroll is not the person's. */
  readonly restoring: boolean;
  /** The last change was the person's own scroll or press: only then does the button move as it comes or goes. */
  readonly byPerson: boolean;
}

export const JUMP_START: JumpState = { offset: undefined, viewport: 0, content: 0, newest: undefined, fresh: false, held: false, restoring: false, byPerson: false };

/** How far the end of the content is below the view. */
export function distanceToEnd(state: JumpState): number {
  return state.offset === undefined ? 0 : Math.max(0, state.content - state.offset - state.viewport);
}

/** The list scrolled, was laid out, or its content changed. A height of 0 is a list that is not on screen: what was known stays. */
export function jumpPlaced(state: JumpState, place: Place): JumpState {
  const scroll = place.offset !== undefined && place.offset !== state.offset;
  const next: JumpState = {
    ...state,
    held: state.held && !scroll,
    restoring: state.restoring && !scroll,
    byPerson: scroll && !state.restoring,
    offset: place.offset ?? state.offset,
    viewport: place.viewport === undefined || place.viewport <= 0 ? state.viewport : place.viewport,
    content: place.content === undefined || place.content <= 0 ? state.content : place.content,
  };
  // Only a scroll says that the person is back at the end: content that grows below is what is new.
  const back = place.offset !== undefined && distanceToEnd(next) <= AT_END;
  return back ? { ...next, fresh: false } : next;
}

/** What stands at the end now. It is new when the person was away from the end as it came. */
export function jumpArrived(state: JumpState, newest: Newest): JumpState {
  const before = state.newest;
  const came = before !== undefined && ((newest.key !== before.key && newest.count >= before.count) || newest.size > before.size);
  return { ...state, newest, byPerson: false, fresh: state.fresh || (came && distanceToEnd(state) > AT_END) };
}

/** The page shows something else now, such as another run's output: nothing of it is new yet. */
export function jumpReplaced(state: JumpState, newest: Newest): JumpState {
  return { ...state, newest, fresh: false, byPerson: false };
}

/** The list was made again. One that goes back to a place keeps what was new below it; one that opens at its end has nothing new. */
export function jumpRemade(state: JumpState, restored: boolean): JumpState {
  return { ...state, offset: undefined, viewport: 0, content: 0, fresh: restored && state.fresh, held: false, restoring: restored, byPerson: false };
}

/**
 * The person opened something in the list. A button that was away does not come up under the pointer that pressed, so
 * that a second press there folds it again: it waits for the person's next scroll. One that is there stays.
 */
export function jumpOpened(state: JumpState): JumpState {
  return jumpShown(state) ? state : { ...state, held: true, byPerson: false };
}

/** The person pressed: the list is at its end. */
export function jumpPressed(state: JumpState): JumpState {
  return { ...state, offset: Math.max(0, state.content - state.viewport), fresh: false, held: false, restoring: false, byPerson: true };
}

/** More than one screen of the list is below the view. */
export function jumpShown(state: JumpState): boolean {
  return !state.held && state.viewport > 0 && distanceToEnd(state) > state.viewport;
}

export function jumpDot(state: JumpState): boolean {
  return jumpShown(state) && state.fresh;
}

/** What stands at the end of a chat: its newest message and how much of the reply being written there is. */
export function newestOfChat(chat: { readonly messages: readonly { readonly id: string }[]; readonly output: string; readonly steps: readonly unknown[] }): Newest {
  return { key: chat.messages.at(-1)?.id ?? "", count: chat.messages.length, size: chat.output.length + chat.steps.length };
}

/** What stands at the end of a command's output: the server sends its end only, so any other text is new. */
export function newestOfText(text: string): Newest {
  return { key: text, count: 0, size: 0 };
}
