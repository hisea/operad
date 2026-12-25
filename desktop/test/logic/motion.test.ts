// The rules of motion (README "Motion", the board `Motion`; owner, 2026-12-20): every duration and curve is in src/logic/motion.ts, the
// same function says what reduced motion gives, and no view writes a number of its own. What the headless run of nsh cannot show (the
// way a native movement goes, not where it ends) is held here as a decision of plain logic, row by row, with reduced motion on and off.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import {
  FILL_STYLE,
  MOTION_MS,
  OPEN_CURVE,
  POPUP_SCALE,
  PULSE_LOW,
  motionRules,
  movesHeight,
  popupFrames,
  popupOrigin,
  popupStyles,
  startsMovement,
  type Cause,
} from "../../src/logic/motion";
import { COPIED_MS } from "../../src/logic/taskid";

const DESKTOP = join(import.meta.dir, "..", "..");
const text = (path: string): string => readFileSync(join(DESKTOP, path), "utf8");
const views = (): string[] =>
  readdirSync(join(DESKTOP, "app"))
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.|-check\./.test(name))
    .map((name) => `app/${name}`);

// The opening tags of a view's source, each whole: the scan skips the strings, the template literals (nested ones too) and the braces inside the tag's props.
function tagsOf(source: string): { readonly start: number; readonly text: string }[] {
  const out: { start: number; text: string }[] = [];
  const skipString = (at: number): number => {
    const quote = source[at];
    let i = at + 1;
    while (i < source.length && source[i] !== quote) {
      if (source[i] === "\\") i += 1;
      else if (quote === "`" && source[i] === "$" && source[i + 1] === "{") i = skipBraces(i + 1);
      i += 1;
    }
    return i;
  };
  const skipBraces = (at: number): number => {
    let depth = 0;
    let i = at;
    for (; i < source.length; i += 1) {
      const char = source[i];
      if (char === '"' || char === "'" || char === "`") i = skipString(i);
      else if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    return i;
  };
  for (let at = 0; at < source.length; at += 1) {
    if (source[at] !== "<" || !/[A-Za-z]/.test(source[at + 1] ?? "") || !/[\s(>{?:&|=,]/.test(source[at - 1] ?? " ")) continue;
    let i = at + 1;
    while (i < source.length) {
      const char = source[i];
      if (char === '"' || char === "'" || char === "`") i = skipString(i);
      else if (char === "{") i = skipBraces(i);
      else if (char === ">" && source[i - 1] !== "=") break;
      i += 1;
    }
    out.push({ start: at, text: source.slice(at, i + 1) });
  }
  return out;
}

describe("the table, with reduced motion off", () => {
  const rules = motionRules(false);

  test("hover and press fill: 120 ms ease-out, the colour only", () => {
    expect(rules.fill).toEqual({ transitionProperty: "background-color", transitionDuration: 120, transitionTimingFunction: "ease-out" });
    expect(rules.fill).toBe(FILL_STYLE);
  });

  test("the chosen pill is nsh's own indicator of Tabs (its spring: 280 ms, damping 0.85, not settable; at once with reduced motion), in both lists of pills, and nothing of the app moves it", () => {
    expect(text("app/ui.tsx")).toContain("indicatorClass={pillClass(\"rounded-[15px]\"");
    expect(text("app/ui.tsx")).toContain("indicatorStyle={pillStyle()}");
    expect(text("app/chain.tsx")).toContain("indicatorClass={pillClass(\"rounded-(--radius-16)\"");
    expect(text("app/chain.tsx")).toContain("indicatorStyle={pillStyle()}");
    expect(text("app/ui.tsx")).toContain("({ boxShadow: shadow(\"lift\") })");
    expect(text("app/ui.tsx")).toContain("`bg-lift ${radius} ${across}`");
    for (const file of views()) {
      expect(text(file), file).not.toMatch(/PillMark|pill-mark|slide\(/);
    }
  });

  test("open and close: the height 220 ms on cubic-bezier(.2,.8,.2,1), the content fades in 120 ms", () => {
    expect(rules.open).toEqual({ layout: { type: "bezier", duration: 220, bezier: [0.2, 0.8, 0.2, 1] }, fadeMs: 120 });
    expect([...OPEN_CURVE]).toEqual([0.2, 0.8, 0.2, 1]);
  });

  test("a menu and a popover: in 140 ms, out 100 ms, scale 0.97 to 1 with a fade, ease-out", () => {
    expect(rules.menu).toEqual({ inMs: 140, outMs: 100, scale: 0.97 });
    const styles = popupStyles(rules.menu, "top left");
    expect(styles.popupStyle).toEqual({ transitionProperty: "opacity, transform", transitionDuration: 140, transitionTimingFunction: "ease-out", transformOrigin: "top left" });
    expect(styles.popupStartingStyle).toEqual({ opacity: 0, transform: [{ scale: 0.97 }] });
    expect(styles.popupEndingStyle).toEqual({ opacity: 0, transitionDuration: 100, transform: [{ scale: 0.97 }] });
  });

  test("a dialog: 180 ms as a menu, its scrim only fades, as long", () => {
    expect(rules.dialog).toEqual({ inMs: 180, outMs: 100, scale: 0.97, scrimMs: 180 });
  });

  test("the steps strip under the toolbar fades in 120 ms", () => {
    expect(rules.strip).toEqual({ fadeMs: 120 });
    expect(rules.fadeEasing).toBe("easeOut");
  });

  test("the check after a copy comes in in 120 ms and stays a second", () => {
    expect(rules.copy).toEqual({ inMs: 120, staysMs: 1000, outMs: 100 });
    expect(COPIED_MS).toBe(1000);
  });

  test("the running pulse: 1.6 s a round, opacity 1 to 0.4, ease in-out", () => {
    expect(rules.pulse).toEqual({ ms: 1600, keyframes: [1, 0.4, 1], easing: "easeInOut" });
    expect(PULSE_LOW).toBe(0.4);
  });

  test("a change of page has no movement", () => {
    expect(rules.page).toBe("none");
  });
});

describe("the table, with reduced motion on", () => {
  const rules = motionRules(true);

  // nsh runs no CSS transition and closes a popup at once under reduced motion (nsh-core transition.rs, nsh-base popup.rs): the table's "same" and "fade only" are not what the app does.
  test("the fill changes at once", () => {
    expect(rules.fill).toBeUndefined();
  });

  test("open and close come at once", () => {
    expect(rules.open).toBeUndefined();
  });

  test("a menu, a popover and a dialog come and go at once: no scale, no time", () => {
    expect(rules.menu).toEqual({ inMs: 0, outMs: 0, scale: 1 });
    expect(rules.dialog).toEqual({ inMs: 0, outMs: 0, scale: 1, scrimMs: 0 });
    const styles = popupStyles(rules.menu, "top left");
    expect(styles.popupStartingStyle).toEqual({ opacity: 0 });
    expect(styles.popupEndingStyle).toEqual({ opacity: 0, transitionDuration: 0 });
  });

  test("the strip comes at once", () => {
    expect(rules.strip).toEqual({ fadeMs: 0 });
    expect(rules.fadeEasing).toBe("easeOut");
  });

  test("the check after a copy is the same", () => {
    expect(rules.copy).toEqual(motionRules(false).copy);
  });

  test("the pulse stands still", () => {
    expect(rules.pulse).toBeUndefined();
  });

  test("a change of page has no movement", () => {
    expect(rules.page).toBe("none");
  });

  test("the rules follow the setting each time they are asked: a change while the app runs is a new answer", () => {
    expect(motionRules(false).reduced).toBe(false);
    expect(motionRules(true).reduced).toBe(true);
    expect(motionRules(true).open).toBeUndefined();
    expect(motionRules(false).open).toBeDefined();
  });
});

describe("what a popup grows from", () => {
  test("the edge that touches its anchor, along the anchor's alignment", () => {
    expect(popupOrigin("bottom", "start")).toBe("top left");
    expect(popupOrigin("bottom", "end")).toBe("top right");
    expect(popupOrigin("top", "start")).toBe("bottom left");
    expect(popupOrigin("top", "end")).toBe("bottom right");
    expect(popupOrigin("bottom", "center")).toBe("top center");
    expect(popupOrigin("right", "start")).toBe("top left");
    expect(popupOrigin("left", "end")).toBe("bottom right");
    expect(popupOrigin()).toBe("top left");
  });

  test("the menu's own scale is the table's 0.97", () => {
    expect(POPUP_SCALE).toBe(0.97);
    expect(MOTION_MS.popupIn).toBe(140);
    expect(MOTION_MS.popupOut).toBe(100);
  });
});

describe("what starts a movement", () => {
  test("only a person's action does: an event, a scroll step and a new message move nothing", () => {
    const answers = (["person", "event", "scroll", "message"] satisfies Cause[]).map((cause) => [cause, startsMovement(cause)]);
    expect(answers).toEqual([
      ["person", true],
      ["event", false],
      ["scroll", false],
      ["message", false],
    ]);
  });

  test("rows that a scrolled page keeps its place for by scrolling do not move in height; at the top they do", () => {
    expect(movesHeight(0)).toBe(true);
    expect(movesHeight(1)).toBe(false);
    expect(movesHeight(480)).toBe(false);
  });

  test("nothing of the table is longer than 260 ms, but the pulse, the second the check stays and the pixel room's turns", () => {
    const longer = Object.entries(MOTION_MS).filter(([, ms]) => ms > 260);
    expect(longer).toEqual([
      ["copyStays", 1000],
      ["pulse", 1600],
      ["roomPerson", 800],
      ["roomMachine", 1600],
    ]);
  });
});

describe("the views write no number of their own", () => {
  const allowed = new Set(["app/motion.ts", "app/pulse.ts"]);

  test("no duration, curve or native movement outside app/motion.ts and app/pulse.ts", () => {
    const banned = [/transitionDuration/, /transitionProperty/, /transitionTimingFunction/, /duration:/, /animateLayout\(/, /Animated\./, /createMotion\(/, /LayoutAnimation/, /\.timing\(/, /\bduration-|\bease-|\btransition-/, /reduceMotion/];
    for (const file of views()) {
      if (allowed.has(file)) continue;
      for (const pattern of banned) expect(text(file), `${file} ${pattern}`).not.toMatch(pattern);
    }
  });

  test("the system's setting is read in one place, and as a signal: the rules follow it while the app runs", () => {
    expect(text("app/motion.ts")).toContain("const current = computed((): MotionRules => motionRules(reduceMotion()));");
    expect(text("app/motion.ts").match(/reduceMotion\(/g)?.length).toBe(1);
    expect(text("app/pulse.ts")).not.toContain("reduceMotion");
  });

  test("the fades take their curve from the rules, and no curve is named in app/motion.ts", () => {
    expect(text("app/motion.ts")).not.toMatch(/easing: "/);
    expect(text("app/motion.ts").match(/easing: rules\(\)\.fadeEasing/g)?.length).toBe(6);
  });

  test("no timer and no frame loop in the rules or their views' side", () => {
    for (const file of ["src/logic/motion.ts", "app/motion.ts", "app/pulse.ts"]) {
      for (const word of ["setTimeout(", "setInterval(", "requestAnimationFrame("]) expect(text(file), `${file} ${word}`).not.toContain(word);
    }
  });

  test("every fill that follows the pointer carries the fill's style", () => {
    // Each tag whose props hold a hover fill, or take one from a constant, has `FILL` among its props. The tag is read whole,
    // with the strings, template literals (nested ones too) and braces of its props, so a class made in a condition or in a template counts.
    const hover = /hover:bg-|focus:bg-|rowIdle|\$\{box\}|\$\{kind\.box\}|\$\{ROW\}/;
    const missing: string[] = [];
    for (const file of views()) {
      if (!file.endsWith(".tsx")) continue;
      const source = text(file);
      for (const tag of tagsOf(source)) {
        if (hover.test(tag.text) && !tag.text.includes("FILL")) missing.push(`${file}:${source.slice(0, tag.start).split("\n").length}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test("the sweep reads a tag whole: a class in a condition and one in a nested template are seen", () => {
    const source = 'const a = <View class={rail ? "hover:bg-hov" : `x ${on ? `y hover:bg-fill` : ""}`} style={FILL}>text</View>; const b = <Text class={`a ${f(`b`)}`}>x</Text>;';
    const tags = tagsOf(source);
    expect(tags.map((tag) => tag.text.includes("FILL"))).toEqual([true, false]);
    expect(tags[0]?.text).toContain("hover:bg-fill");
  });

  test("every menu, popover and list that opens comes and goes with the rules' styles", () => {
    for (const file of views()) {
      const source = text(file);
      const sites = source.match(/popupClass=/g)?.length ?? 0;
      if (sites === 0) continue;
      expect(source.match(/popupStyle=\{popupMotion\(/g)?.length, `${file} popupStyle`).toBe(sites);
      expect(source.match(/popupStartingStyle=\{popupMotion\(/g)?.length, `${file} popupStartingStyle`).toBe(sites);
      expect(source.match(/popupEndingStyle=\{popupMotion\(/g)?.length, `${file} popupEndingStyle`).toBe(sites);
    }
  });

  test("a menu's surface that is not an nsh popup (no popupClass) has the popup motion too, but the tray panel, a window the system's tray opens, and the ground under a row's dots", () => {
    const found: string[] = [];
    for (const file of views()) {
      if (!file.endsWith(".tsx")) continue;
      for (const tag of tagsOf(text(file))) {
        if (!/bg-menu/.test(tag.text) || /popupClass=/.test(tag.text)) continue;
        // The list of commands over the message field is a view of its own: it comes and goes by `popupPresence`.
        if (tag.text.includes("presence.style()")) continue;
        found.push(file);
      }
    }
    // The tray panel is the content of a window the tray icon opens (nsh's popup window), not a menu or a popover of the board's table: the system shows it.
    // botlist.tsx has one tag on `menu` that is no menu: the small square under the button at the end of a row in the bot's
    // popover. It covers the row's text in the row's colour and comes with the row's pointer, so it has no popup motion.
    expect(found).toEqual(["app/panel.tsx", "app/botlist.tsx"]);
    expect(text("app/botmenu.tsx")).toContain("const presence = popupPresence(() => props.commands().length > 0);");
    expect(text("app/motion.ts")).toContain('...(going() ? { pointerEvents: "none" } : {})');
  });

  // The view tests read the value of this pulse, but cannot see which view is drawn with it.
  test("the busy Yes dot of the question about this computer's server is drawn with the pulse's opacity", () => {
    const dot = tagsOf(text("app/keeprunning.tsx")).filter((tag) => tag.text.includes('testID="keep-dot"'));
    expect(dot).toHaveLength(1);
    expect(dot[0]?.text).toContain("style={{ opacity: pulse }}");
  });

  test("a popup that is a view of its own comes in as a menu does and goes out in the menu's out time, from the same scale", () => {
    const menu = motionRules(false).menu;
    expect(popupFrames(menu)).toEqual({
      enter: { keyframes: { opacity: [0, 1], scale: [0.97, 1] }, duration: 140, easing: "easeOut" },
      leave: { keyframes: { opacity: [1, 0], scale: [1, 0.97] }, duration: 100, easing: "easeOut" },
    });
    // With reduced motion it is not used (the list comes and goes at once); its frames are the fade alone, with no time.
    expect(popupFrames(motionRules(true).menu)).toEqual({
      enter: { keyframes: { opacity: [0, 1] }, duration: 0, easing: "easeOut" },
      leave: { keyframes: { opacity: [1, 0] }, duration: 0, easing: "easeOut" },
    });
  });

  test("a movement is started in a person's press only, never in an effect, an event or a scroll handler", () => {
    // Open and close: each call stands in the handler of a press, before the change it moves.
    for (const [file, call] of [
      ["app/pages.tsx", "openClose(box, `chain:${task.id}`, next);\n    openChains.update"],
      ["app/scheduled.tsx", "openClose(box, `scheduled:${task.id}`, !expanded());\n    openRows.update"],
      ["app/chain.tsx", "openClose(box, \"runs\", !props.open(), props.scrollOffset?.() ?? 0);\n    props.onToggle();"],
      ["app/chat.tsx", "openClose(box, key, !props.open(key));\n          props.toggle(key);"],
      ["app/chat.tsx", "openClose(box, groupKey, !isOpen());\n          props.toggle(groupKey);"],
      ["app/chat.tsx", "openClose(box, thoughtKey, !isOpen());\n        props.toggle(thoughtKey);"],
      ["app/chat.tsx", "if (!(wasOpen && props.onFold !== undefined)) openClose(box, runKey, !wasOpen);\n          props.toggle(runKey);"],
      ["app/chat.tsx", "openClose(foldBox, foldKey, !props.open(foldKey));\n                  props.toggle(foldKey);"],
    ] as const) {
      expect(text(file), `${file} ${call}`).toContain(call);
    }
    // The rules' own functions are the only callers of the native movement, and they are asked for a cause that is a person by default.
    expect(text("app/motion.ts")).toContain("cause: Cause = \"person\"");
    expect(text("app/motion.ts").match(/!startsMovement\(cause\)/g)?.length).toBe(1);
    // Nothing starts a movement from an effect or from the change stream.
    for (const file of views()) {
      if (file === "app/motion.ts") continue;
      expect(text(file), file).not.toMatch(/effect\(\(\) => \{[^}]*(openClose)\(/);
      expect(text(file), file).not.toMatch(/changes\.[a-z]+\([^)]*(openClose)\(/);
    }
  });
});

describe("open and close", () => {
  test("a person's open or close animates the layout with the rule's height phase, then logs it (the harness shows only the end of the height)", () => {
    expect(text("app/motion.ts")).toContain('view.animateLayout(rule.layout);\n  started.push(opening ? "open" : "close");');
    expect(text("app/motion.ts")).toContain('fadeIn("content", rules().open?.fadeMs ?? 0)');
  });
});

describe("the button that jumps to the end of a list", () => {
  test("in 150 ms with a rise of 4, out in 100 ms; with reduced motion no movement", () => {
    expect(motionRules(false).jump).toEqual({ inMs: 150, outMs: 100, rise: 4 });
    expect(motionRules(true).jump).toBeUndefined();
  });

  test("it comes by the fade and the rise and goes by the fade alone (the harness shows only the end of each)", () => {
    const source = text("app/motion.ts");
    const presence = source.slice(source.indexOf("export function jumpPresence"), source.indexOf("export function fadeIn"));
    expect(presence).toContain("rise.set(rule.rise)");
    expect(presence.match(/rise\.timing\(/g)?.length).toBe(1);
    expect(presence).toContain("opacity.timing(0, { duration: rule.outMs");
  });
});

describe("the working dot", () => {
  test("both apps' dots are bound to the one pulse, which the apps' tests read in the middle of a round", () => {
    const phone = readFileSync(join(import.meta.dir, "..", "..", "..", "ios", "app", "transcript.tsx"), "utf8");
    for (const source of [text("app/chat.tsx"), phone]) {
      expect(source).toContain("const pulse = pulseOpacity(");
      expect(source).toContain('<View testID="working-dot" style={{ opacity: pulse }}');
    }
  });
});

describe("the check after a copy", () => {
  test("both places that show it fade it in by the rule's time (the headless harness shows only the end of the fade)", () => {
    expect(text("app/taskid.tsx")).toContain('fadeWhen("check", rules().copy.inMs, copied, rules().copy.outMs)');
    expect(text("app/taskid.tsx")).toContain("if (!checkFade.present()) return null;");
    expect(text("app/taskid.tsx")).toContain("style={checkFade.style()}");
    expect(text("app/taskchip.tsx")).toContain('fadeWhen("check", rules().copy.inMs, () => face() === "check", rules().copy.outMs)');
    expect(text("app/taskchip.tsx")).toContain('now === "check" || checkFade.present()');
    expect(text("app/taskchip.tsx")).toContain("style={checkFade.style()}");
  });
});
