import { describe, expect, test } from "bun:test";
import {
  AT_END,
  distanceToEnd,
  JUMP_START,
  jumpArrived,
  jumpDot,
  jumpOpened,
  jumpPlaced,
  jumpPressed,
  jumpRemade,
  jumpReplaced,
  jumpShown,
  newestOfChat,
  newestOfText,
  type JumpState,
} from "../../src/logic/jump";

const chat = (messages: number, output = "", steps = 0) => newestOfChat({ messages: Array.from({ length: messages }, (_, i) => ({ id: `m${i}` })), output, steps: Array.from({ length: steps }, () => 0) });

/** A list 500 high of 3000, `above` points short of its end. */
const at = (above: number, state: JumpState = jumpArrived(JUMP_START, chat(3))): JumpState => jumpPlaced(state, { offset: 2500 - above, viewport: 500, content: 3000 });

describe("shown by distance", () => {
  test("only when more than one screen is below", () => {
    expect(jumpShown(at(0))).toBe(false);
    expect(jumpShown(at(500))).toBe(false);
    expect(jumpShown(at(501))).toBe(true);
  });

  test("a list that was just made stands at its end, whatever its content", () => {
    const made = jumpPlaced(jumpPlaced(JUMP_START, { viewport: 500 }), { content: 3000 });
    expect(distanceToEnd(made)).toBe(0);
    expect(jumpShown(made)).toBe(false);
  });

  test("content that grows below a reader counts at once, and a height of 0 (not on screen) changes nothing", () => {
    const reading = at(400);
    expect(jumpShown(jumpPlaced(reading, { content: 3200 }))).toBe(true);
    expect(jumpShown(jumpPlaced(at(900), { viewport: 0, content: 0 }))).toBe(true);
  });

  test("a press puts it away at once", () => {
    expect(jumpShown(jumpPressed(at(2000)))).toBe(false);
    expect(distanceToEnd(jumpPressed(at(2000)))).toBe(0);
  });
});

describe("the dot", () => {
  test("a new message or more of the reply while away sets it; near the end nothing is new", () => {
    expect(jumpDot(at(900))).toBe(false);
    expect(jumpDot(jumpArrived(at(900), chat(4)))).toBe(true);
    expect(jumpDot(jumpArrived(at(900), chat(3, "He")))).toBe(true);
    expect(jumpDot(jumpArrived(at(900), chat(3, "", 1)))).toBe(true);
    const near = jumpArrived(at(AT_END), chat(4));
    expect(jumpDot(jumpPlaced(near, { offset: 1000 }))).toBe(false);
  });

  test("what came a short way above the end shows once the person goes further", () => {
    const came = jumpArrived(at(200), chat(4));
    expect(jumpShown(came)).toBe(false);
    expect(jumpDot(jumpPlaced(came, { offset: 1000 }))).toBe(true);
  });

  test("the same chat read again, a reply that ends without a message and a row that goes are nothing new", () => {
    expect(jumpDot(jumpArrived(at(900), chat(3)))).toBe(false);
    expect(jumpDot(jumpArrived(jumpArrived(at(0, jumpArrived(JUMP_START, chat(3, "Hello"))), chat(3, "Hello")), chat(3)))).toBe(false);
    const away = jumpPlaced(jumpArrived(jumpPlaced(JUMP_START, { viewport: 500 }), chat(3, "Hello")), { offset: 1000, content: 3000 });
    expect(jumpDot(jumpArrived(away, chat(3)))).toBe(false);
    expect(jumpDot(jumpArrived(away, chat(2, "Hello")))).toBe(false);
  });

  test("it goes when the person is back at the end, by a scroll or a press", () => {
    const fresh = jumpArrived(at(900), chat(4));
    expect(jumpDot(jumpPlaced(jumpPlaced(fresh, { offset: 2500 }), { offset: 1000 }))).toBe(false);
    expect(jumpDot(jumpPlaced(jumpPressed(fresh), { offset: 1000 }))).toBe(false);
  });

  test("a list made again keeps it only when it goes back to a place", () => {
    const fresh = jumpArrived(at(900), chat(4));
    const back = (restored: boolean): JumpState => jumpPlaced(jumpRemade(fresh, restored), { offset: 1000, viewport: 500, content: 3000 });
    expect(jumpDot(back(true))).toBe(true);
    expect(jumpDot(back(false))).toBe(false);
    expect(jumpShown(jumpRemade(fresh, true))).toBe(false);
  });

  test("another run's output in the same place is a new start, not something new", () => {
    const fresh = jumpArrived(at(900, jumpArrived(JUMP_START, newestOfText("one"))), newestOfText("two"));
    const other = jumpReplaced(fresh, newestOfText("other"));
    expect(jumpDot(other)).toBe(false);
    expect(jumpDot(jumpArrived(other, newestOfText("other, longer")))).toBe(true);
  });

  test("a command's output is new when its text changes", () => {
    const away = at(900, jumpArrived(JUMP_START, newestOfText("one")));
    expect(jumpDot(jumpArrived(away, newestOfText("one")))).toBe(false);
    expect(jumpDot(jumpArrived(away, newestOfText("two")))).toBe(true);
  });
});

describe("after a press that opens something", () => {
  test("a button that was away waits for the person's next scroll, whatever grows meanwhile", () => {
    const grown = jumpPlaced(jumpOpened(at(0)), { content: 6000 });
    expect(jumpShown(grown)).toBe(false);
    expect(jumpShown(jumpPlaced(grown, { offset: 2500, content: 6000 }))).toBe(false);
    expect(jumpShown(jumpPlaced(grown, { offset: 2470, content: 6000 }))).toBe(true);
  });

  test("a button that is there stays", () => {
    expect(jumpShown(jumpOpened(at(900)))).toBe(true);
  });
});

describe("who brought it about", () => {
  test("the person's scroll and press, not content, a message or a list put back to its place", () => {
    expect(at(900).byPerson).toBe(true);
    expect(jumpPressed(at(900)).byPerson).toBe(true);
    expect(jumpPlaced(at(400), { content: 3200 }).byPerson).toBe(false);
    expect(jumpArrived(at(900), chat(4)).byPerson).toBe(false);
    const back = jumpPlaced(jumpRemade(at(900), true), { offset: 1000, viewport: 500, content: 3000 });
    expect(back.byPerson).toBe(false);
    expect(jumpPlaced(back, { offset: 900 }).byPerson).toBe(true);
  });
});
