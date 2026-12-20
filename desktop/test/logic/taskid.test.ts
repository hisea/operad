// A task's id pill: the second of its check mark on a clock handed in, the failed copy, the label, where an id stands in a line.
import { describe, expect, test } from "bun:test";
import { COPIED_MS, copyId, checkMarkSource, copyLabel, copyMark, lineParts, type CopyMark, type Timers } from "../../src/logic/taskid";

/** A clock the test moves. */
function clock(): Timers & { advance(ms: number): void; readonly pending: () => number } {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; run: () => void }>();
  return {
    set: (run, ms) => {
      const handle = next++;
      due.set(handle, { at: now + ms, run });
      return handle;
    },
    clear: (handle) => void due.delete(handle as number),
    advance: (ms) => {
      now += ms;
      for (const [handle, timer] of [...due]) {
        if (timer.at <= now) {
          due.delete(handle);
          timer.run();
        }
      }
    },
    pending: () => due.size,
  };
}

function marked() {
  const time = clock();
  const shown: boolean[] = [];
  const mark = copyMark(time, (on) => shown.push(on));
  return { time, shown, mark };
}

describe("the check mark's second", () => {
  test("shows at once and goes a second later", () => {
    const { time, shown, mark } = marked();
    mark.show();
    expect(shown).toEqual([true]);
    time.advance(COPIED_MS - 1);
    expect(shown).toEqual([true]);
    time.advance(1);
    expect(shown).toEqual([true, false]);
  });

  test("a second click starts the second again", () => {
    const { time, shown, mark } = marked();
    mark.show();
    time.advance(600);
    mark.show();
    time.advance(600);
    expect(shown.at(-1)).toBe(true);
    time.advance(400);
    expect(shown.at(-1)).toBe(false);
    expect(time.pending()).toBe(0);
  });

  test("hide takes it away at once and leaves no timer", () => {
    const { time, shown, mark } = marked();
    mark.show();
    mark.hide();
    expect(shown).toEqual([true, false]);
    expect(time.pending()).toBe(0);
  });
});

describe("copying", () => {
  const spy = () => {
    const calls: string[] = [];
    const mark: CopyMark = { show: () => void calls.push("show"), hide: () => void calls.push("hide") };
    return { calls, mark };
  };

  test("copies the full id and then shows the mark", async () => {
    const { calls, mark } = spy();
    const written: string[] = [];
    const done = await copyId("261218-fsd1", async (text) => (written.push(text), "written"), mark);
    expect(done).toBe(true);
    expect(written).toEqual(["261218-fsd1"]);
    expect(calls).toEqual(["show"]);
  });

  test("a platform that does not say counts as copied", async () => {
    const { calls, mark } = spy();
    expect(await copyId("x", async () => "requested", mark)).toBe(true);
    expect(calls).toEqual(["show"]);
  });

  test("a copy that fails or throws shows no mark", async () => {
    const { calls, mark } = spy();
    expect(await copyId("x", async () => "failed", mark)).toBe(false);
    expect(
      await copyId("x", () => Promise.reject(new Error("no")), mark),
    ).toBe(false);
    expect(calls).not.toContain("show");
  });

  test("a copy that fails right after one that worked takes the earlier mark away", async () => {
    const time = clock();
    const shown: boolean[] = [];
    const mark = copyMark(time, (on) => shown.push(on));
    expect(await copyId("x", async () => "written", mark)).toBe(true);
    time.advance(300);
    expect(await copyId("x", async () => "failed", mark)).toBe(false);
    expect(shown.at(-1)).toBe(false);
    expect(time.pending()).toBe(0);
    await copyId("x", async () => "written", mark);
    expect(await copyId("x", () => Promise.reject(new Error("no")), mark)).toBe(false);
    expect(shown.at(-1)).toBe(false);
  });

  test("the label is the word Copy and the id, no word added", () => {
    expect(copyLabel("Copy", "261218-fsd1")).toBe("Copy 261218-fsd1");
    expect(copyLabel("复制", "261218-fsd1")).toBe("复制 261218-fsd1");
  });
});

describe("an id in a line of text", () => {
  test("is cut out of the words around it", () => {
    expect(lineParts("waiting for 261217-xpwm")).toEqual([{ text: "waiting for " }, { id: "261217-xpwm" }]);
    expect(lineParts("waiting for tasks: 261217-xpwm, 261217-r7hb, going")).toEqual([
      { text: "waiting for tasks: " },
      { id: "261217-xpwm" },
      { text: ", " },
      { id: "261217-r7hb" },
      { text: ", going" },
    ]);
    expect(lineParts("261217-xpwm-3 is next")).toEqual([{ id: "261217-xpwm-3" }, { text: " is next" }]);
  });

  test("a line without an id, or with a word that only looks like one, stays text", () => {
    expect(lineParts("waiting for acceptance")).toEqual([{ text: "waiting for acceptance" }]);
    expect(lineParts("see 2612170-xpwm and a261217-xpwm")).toEqual([{ text: "see 2612170-xpwm and a261217-xpwm" }]);
    expect(lineParts("")).toEqual([]);
  });
});


describe("the check mark", () => {
  test("is drawn in the color it is given, the theme's ok", () => {
    const svg = decodeURIComponent(checkMarkSource("#1d7a4bff").replace("data:image/svg+xml,", ""));
    expect(svg).toContain('stroke="#1d7a4b"');
    expect(svg).toContain('stroke-width="2.4"');
  });
});
