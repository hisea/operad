// The sidebar's groups: the order, what opens and closes, what desktop.json keeps, when a closed heading
// stands for the page, and the branch line's path.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { groupsOpenOf, withGroupOpen } from "../../src/logic/settings";
import {
  ALL_OPEN,
  BRANCH,
  GROUP_ORDER,
  INITIAL_GROUPS,
  branchColor,
  branchHeight,
  branchPath,
  branchSvg,
  leadSvg,
  groupsOpenFrom,
  headingOn,
  loadedGroups,
  toggledGroup,
  withGroupValue,
} from "../../src/logic/sidegroups";

test("Bots stand above Projects", () => {
  expect(GROUP_ORDER).toEqual(["bots", "projects"]);
});

test("both groups are open at first, and a toggle closes and opens one without touching the other", () => {
  expect(INITIAL_GROUPS.open).toEqual({ bots: true, projects: true });
  const closed = toggledGroup(INITIAL_GROUPS, "bots");
  expect(closed.open).toEqual({ bots: false, projects: true });
  expect(toggledGroup(closed, "bots").open).toEqual(ALL_OPEN);
  expect(toggledGroup(closed, "projects").open).toEqual({ bots: false, projects: false });
});

test("a saved choice read after the person toggled does not undo the toggle, and applies to the other group", () => {
  const toggled = toggledGroup(INITIAL_GROUPS, "bots");
  expect(loadedGroups(toggled, { bots: false, projects: false }).open).toEqual({ bots: false, projects: false });
  expect(loadedGroups(toggled, { bots: true, projects: false }).open).toEqual({ bots: false, projects: false });
  expect(loadedGroups(INITIAL_GROUPS, { bots: true, projects: false }).open).toEqual({ bots: true, projects: false });
  const twice = toggledGroup(toggled, "bots");
  expect(loadedGroups(twice, { bots: false, projects: true }).open.bots).toBe(true);
});

test("only a false closes a group; a missing or unknown value is open", () => {
  expect(groupsOpenFrom(undefined)).toEqual(ALL_OPEN);
  expect(groupsOpenFrom("closed")).toEqual(ALL_OPEN);
  expect(groupsOpenFrom(null)).toEqual(ALL_OPEN);
  expect(groupsOpenFrom([false, false])).toEqual(ALL_OPEN);
  expect(groupsOpenFrom({ bots: 0, projects: "no" })).toEqual(ALL_OPEN);
  expect(groupsOpenFrom({ bots: false })).toEqual({ bots: false, projects: true });
  expect(groupsOpenFrom({ bots: true, projects: false })).toEqual({ bots: true, projects: false });
});

test("desktop.json holds the groups beside every other setting, and a write of one group keeps the other", () => {
  expect(groupsOpenOf(undefined)).toEqual(ALL_OPEN);
  expect(groupsOpenOf("not json")).toEqual(ALL_OPEN);
  const start = JSON.stringify({ askedService: true, listWidth: 300, fonts: { code: { size: 14 } }, sidebarGroups: { projects: false, later: 1 } });
  const bots = withGroupOpen(start, "bots", false);
  expect(JSON.parse(bots)).toEqual({ askedService: true, listWidth: 300, fonts: { code: { size: 14 } }, sidebarGroups: { projects: false, later: 1, bots: false } });
  expect(groupsOpenOf(bots)).toEqual({ bots: false, projects: false });
  expect(groupsOpenOf(withGroupOpen(bots, "projects", true))).toEqual({ bots: false, projects: true });
  expect(JSON.parse(withGroupOpen(undefined, "projects", false))).toEqual({ sidebarGroups: { projects: false } });
  expect(withGroupValue("broken", "bots", true)).toEqual({ bots: true });
});

test("a closed group's heading stands for the open page only while the group is closed and holds it", () => {
  expect(headingOn(false, true)).toBe(true);
  expect(headingOn(true, true)).toBe(false);
  expect(headingOn(false, false)).toBe(false);
  expect(headingOn(true, false)).toBe(false);
});

test("an item's piece of the line: down from the heading's icon, a curve of radius 8 into the item's middle, ending 2 before it", () => {
  // The line is at x 18 (under the 16px icon's middle), the item's middle is 15, the curve starts 8 above it and ends at x 26,
  // and the line ends at x 30: the item starts at 32.
  expect(BRANCH).toMatchObject({ lineX: 18, radius: 8, endX: 30, width: 32, stroke: 1.5 });
  expect(BRANCH.width - BRANCH.endX).toBe(2);
  expect(branchPath(false)).toBe("M18 0V31M18 7Q18 15 26 15H30");
});

test("the last item's piece stops at its curve: no vertical runs past it, and it is a gap shorter", () => {
  expect(branchPath(true)).toBe("M18 0V7Q18 15 26 15H30");
  expect(branchHeight(false)).toBe(31);
  expect(branchHeight(true)).toBe(30);
});

test("the pieces of a list join: each one's vertical reaches the next one's top, and the first starts at the heading", () => {
  for (const last of [false, true]) {
    const svg = branchSvg(last, "#dcdce2");
    expect(svg).toContain('stroke="#dcdce2"');
    expect(svg).toContain('stroke-width="1.5"');
    expect(svg).toContain(`viewBox="0 0 32 ${branchHeight(last)}"`);
  }
  expect(branchSvg(false, "#dcdce2")).toContain('d="M18 0V31M18 7Q18 15 26 15H30"');
  expect(branchSvg(true, "#dcdce2")).not.toContain("V31");
  expect(branchSvg(true, "#dcdce2")).toContain('d="M18 0V7Q18 15 26 15H30"');
});

// The line is translucent, so no point may be stroked twice: each piece is one path (one stroke), and the pieces (the
// 1px lead, then one per item) are stacked in a column that meets end to end.
for (const count of [1, 2, 3]) {
  test(`a group of ${count}: every piece is one stroked path and the pieces meet end to end without overlap`, () => {
    const pieces: { top: number; height: number; svg: string }[] = [{ top: -1, height: BRANCH.gap, svg: leadSvg("#000000") }];
    let top = 0;
    for (let at = 0; at < count; at += 1) {
      const last = at === count - 1;
      pieces.push({ top, height: branchHeight(last), svg: branchSvg(last, "#000000") });
      top += branchHeight(last);
    }
    pieces.forEach((piece, at) => {
      expect(piece.svg.match(/<path /g)?.length).toBe(1);
      expect(piece.svg).toContain(`height="${piece.height}"`);
      const before = pieces[at - 1];
      if (before !== undefined) expect(before.top + before.height).toBe(piece.top);
    });
  });
}

test("the 1px between the heading and the first item is drawn as the line's own piece: as wide as the others, 1 high, on the same vertical", () => {
  const svg = leadSvg("#dcdce2");
  expect(svg).toContain('width="32" height="1"');
  expect(svg).toContain('viewBox="0 0 32 1"');
  expect(svg).toContain('stroke="#dcdce2"');
  expect(svg).toContain('stroke-width="1.5"');
  expect(svg).toContain('d="M18 0V1"');
});

for (const id of ["light", "dark", "paper", "paper-dark"]) {
  test(`${id}: the branch line is the see-through tint of ink (16 %), not the opaque faint`, () => {
    const file = JSON.parse(readFileSync(new URL(`../../themes/${id}.tokens.json`, import.meta.url), "utf8")) as {
      readonly color: Readonly<Record<string, { readonly $value: string }>>;
    };
    const ink = `${file.color["ink"]?.$value.toLowerCase()}ff`;
    const faint = `${file.color["faint"]?.$value.toLowerCase()}ff`;
    const line = branchColor(ink);
    expect(line).toBe(`${ink.slice(0, 7)}29`);
    expect(line).not.toBe(faint);
    expect(line.slice(0, 7)).not.toBe(faint.slice(0, 7));
  });
}
