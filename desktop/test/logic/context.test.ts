import { describe, expect, test } from "bun:test";
import { applyEvent, chatView } from "../../src/logic/chatstate";
import { contextColumns, contextRing, contextRingSource, contextRingSvg, NEARLY_USED_UP_PERCENT, ringTokens } from "../../src/logic/context";
import { setWordsLanguage, WORDS } from "../../src/logic/words";
import { chat, message } from "../fake";

describe("the context ring", () => {
  test("says Context used and the whole percent, and has a drawn share", () => {
    expect(contextRing({ used: 38_000, window: 100_000 })).toEqual({
      percent: 38,
      fraction: 0.38,
      nearlyUsedUp: false,
      label: "Context used: 38%",
    });
    expect(WORDS.contextUsed(38)).toBe("Context used: 38%");
    expect(contextRing({ used: 1, window: 3 })?.percent).toBe(33);
  });

  test("no numbers, no ring: never 0%", () => {
    expect(contextRing(undefined)).toBeUndefined();
    expect(contextRing({ used: 5, window: 0 })).toBeUndefined();
    expect(contextRing({ used: -1, window: 10 })).toBeUndefined();
    expect(contextRing({ used: 0, window: 10 })?.label).toBe("Context used: 0%");
  });

  test("over the window shows as full", () => {
    const ring = contextRing({ used: 250, window: 100 });
    expect(ring?.percent).toBe(100);
    expect(ring?.fraction).toBe(1);
    expect(ring?.label).toBe("Context used: 100%");
  });

  test("near full is the warning colour's limit, from the share used", () => {
    expect(NEARLY_USED_UP_PERCENT).toBe(85);
    expect(contextRing({ used: 84, window: 100 })?.nearlyUsedUp).toBe(false);
    expect(contextRing({ used: 85, window: 100 })?.nearlyUsedUp).toBe(true);
    expect(contextRing({ used: 130, window: 100 })?.nearlyUsedUp).toBe(true);
  });

  test("the ring is drawn in faint and weak, and in warn when nearly used up", () => {
    expect(ringTokens({ nearlyUsedUp: false })).toEqual({ track: "faint", arc: "weak" });
    expect(ringTokens({ nearlyUsedUp: true })).toEqual({ track: "faint", arc: "warn" });
  });

  test("the drawing is the board's: a track, and an arc from the top clockwise", () => {
    const quarter = contextRingSvg(0.25, "#111", "#222");
    expect(quarter).toContain('viewBox="0 0 16 16"');
    expect(quarter).toContain('<circle cx="8" cy="8" r="5.6" stroke="#111"/>');
    expect(quarter).toContain('d="M8 2.4A5.6 5.6 0 0 1 13.6 8" stroke="#222"');
    // Past half the arc is the large one.
    expect(contextRingSvg(0.75, "#111", "#222")).toContain("A5.6 5.6 0 1 1 2.4 8");
    // Nothing used is the track alone; all used is a whole circle in the arc's colour.
    expect(contextRingSvg(0, "#111", "#222")).not.toContain("#222");
    expect(contextRingSvg(1, "#111", "#222")).not.toContain("#111");
    expect(contextRingSvg(1, "#111", "#222")).toContain('r="5.6" stroke="#222"');
    expect(contextRingSource(0.5, "#111111ff", "#222222ff")).toContain(encodeURIComponent('stroke="#111111"'));
  });
});

describe("the context of an open chat", () => {
  test("comes with the read and is replaced by each agent reply, which brings its own numbers or none", () => {
    let view = chatView(chat({ context: { used: 10, window: 100 } }));
    expect(view.context).toEqual({ used: 10, window: 100 });
    view = applyEvent(view, { id: "6", data: { type: "message", message: message({ id: "m2", context: { used: 50, window: 100 } }) } });
    expect(view.context).toEqual({ used: 50, window: 100 });
    // A person's message changes nothing; the same agent message again changes nothing.
    view = applyEvent(view, { id: "7", data: { type: "message", message: message({ id: "m3", from: "person" }) } });
    expect(view.context).toEqual({ used: 50, window: 100 });
    // An agent reply without numbers: the older reply's are not kept beside it.
    view = applyEvent(view, { id: "8", data: { type: "message", message: message({ id: "m4" }) } });
    expect(view.context).toBeUndefined();
    expect(chatView(chat()).context).toBeUndefined();
  });
});

describe("the menu's context line as two columns", () => {
  test("the label's word gives both, in English and in Chinese", () => {
    const ring = contextRing({ used: 38_000, window: 100_000 });
    if (ring === undefined) throw new Error("no ring");
    expect(contextColumns(ring)).toEqual({ name: "Context used", value: "38%" });
    setWordsLanguage("zh-Hans");
    const zh = contextRing({ used: 38_000, window: 100_000 });
    if (zh === undefined) throw new Error("no ring");
    expect(contextColumns(zh)).toEqual({ name: "已用上下文", value: "38%" });
    setWordsLanguage("en");
  });
});
