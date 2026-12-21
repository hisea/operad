// The sidebar's two groups, Bots then Projects (board SidebarTree): which are
// open, what is kept of it in `desktop.json`, when a closed group's heading
// stands for the open page, and the branch line that runs down from a
// heading's icon and turns into each item. Plain logic; app/sidebargroup.tsx draws it.

export type GroupKey = "bots" | "projects";

/** The groups in the order they stand in the sidebar, the 72px one too. */
export const GROUP_ORDER: readonly GroupKey[] = ["bots", "projects"];

export type GroupsOpen = Readonly<Record<GroupKey, boolean>>;

/** Both are open at first. */
export const ALL_OPEN: GroupsOpen = { bots: true, projects: true };

/** What the person has opened or closed, and which groups they changed before the saved choice was read. */
export interface GroupsState {
  readonly open: GroupsOpen;
  readonly touched: readonly GroupKey[];
}

export const INITIAL_GROUPS: GroupsState = { open: ALL_OPEN, touched: [] };

/** The state after a click, Return or Space on a heading. */
export function toggledGroup(state: GroupsState, group: GroupKey): GroupsState {
  return {
    open: { ...state.open, [group]: !state.open[group] },
    touched: state.touched.includes(group) ? state.touched : [...state.touched, group],
  };
}

/** The saved choice applied to the groups the person has not changed since: a toggle made before the read wins. */
export function loadedGroups(state: GroupsState, saved: GroupsOpen): GroupsState {
  return {
    open: {
      bots: state.touched.includes("bots") ? state.open.bots : saved.bots,
      projects: state.touched.includes("projects") ? state.open.projects : saved.projects,
    },
    touched: state.touched,
  };
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** What the file holds for the groups: only `false` closes one; a missing or unknown value is open. */
export function groupsOpenFrom(value: unknown): GroupsOpen {
  const record = recordOf(value);
  return { bots: record["bots"] !== false, projects: record["projects"] !== false };
}

/** The `sidebarGroups` value to keep with `group` set to `open`; the other group's value and any other key stay as they are. */
export function withGroupValue(value: unknown, group: GroupKey, open: boolean): Record<string, unknown> {
  return { ...recordOf(value), [group]: open };
}

/** A closed group's heading takes the current item's look while the open page belongs to the group. */
export function headingOn(open: boolean, holdsCurrentPage: boolean): boolean {
  return !open && holdsCurrentPage;
}

/**
 * The branch line's colour from the theme's `ink` (`#rrggbbaa`): `ink` at 16 %. The sidebar's ground is see-through, so
 * an opaque token is lighter than the ground in the light themes (darker in the dark ones) over a dark (light) desktop;
 * a tint of `ink` is always a little darker (lighter) than whatever the ground is over.
 */
export const BRANCH_SHARE = 0.16;
export function branchColor(ink: string): string {
  const alpha = Math.round(BRANCH_SHARE * 255).toString(16).padStart(2, "0");
  return `${ink.slice(0, 7)}${alpha}`;
}

/** The branch line is drawn on a grid 32 wide and 31 high for each item: 30 for the item, 1 between items (30 for the last). */
export const BRANCH = {
  width: 32,
  item: 30,
  gap: 1,
  /** The line's x: under the middle of the heading's 16px icon. */
  lineX: 18,
  /** The curve's radius. */
  radius: 8,
  /** Where the line ends: 2 before the item's left edge. */
  endX: 30,
  stroke: 1.5,
} as const;

/** The height of an item's piece: a gap more than the item unless it is the last. */
export function branchHeight(last: boolean): number {
  return last ? BRANCH.item : BRANCH.item + BRANCH.gap;
}

/**
 * The line's pieces for one item, in its own coordinates (its top is 0): the vertical that runs on to the next item
 * (none for the last, so no line stands past it) and the turn into this item, a curve of radius 8 from the vertical to
 * the horizontal at the item's middle, ending 2 before the item. The last item's turn also carries the vertical down to it.
 */
export function branchPath(last: boolean): string {
  const middle = BRANCH.item / 2;
  const { lineX, radius, endX } = BRANCH;
  const top = middle - radius;
  const curve = `Q${lineX} ${middle} ${lineX + radius} ${middle}H${endX}`;
  if (last) return `M${lineX} 0V${top}${curve}`;
  // Two subpaths of one path: stroked once, so the translucent colour does not stack where the turn starts on the vertical.
  return `M${lineX} 0V${branchHeight(false)}M${lineX} ${top}${curve}`;
}

/** The 1px between the heading and the first item: the line goes on through it, so the line starts at the heading. 32 wide as the pieces are. */
export function leadSvg(color: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${BRANCH.width}" height="${BRANCH.gap}" viewBox="0 0 ${BRANCH.width} ${BRANCH.gap}" fill="none" ` +
    `stroke="${color}" stroke-width="${BRANCH.stroke}"><path d="M${BRANCH.lineX} 0V${BRANCH.gap}"/></svg>`
  );
}

/** The piece's SVG in `color` (a resolved theme color), on its grid: 32 by 31, and 32 by 30 for the last. */
export function branchSvg(last: boolean, color: string): string {
  const height = branchHeight(last);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${BRANCH.width}" height="${height}" viewBox="0 0 ${BRANCH.width} ${height}" fill="none" ` +
    `stroke="${color}" stroke-width="${BRANCH.stroke}" stroke-linecap="round"><path d="${branchPath(last)}"/></svg>`
  );
}

/** The second level under an item (the open bot's topics): its line stands under the middle of the item's start, 40, and turns into rows 50 in. */
export const CHILD_BRANCH = {
  width: 50,
  lineX: 40,
  /** The curve: 8 down the vertical and 6 across into the row. */
  drop: 8,
  reach: 6,
  endX: 48,
} as const;

/**
 * The line's pieces for one row of the second level, in its own coordinates: the first level's vertical goes on past
 * it while the item it hangs under is not the last of its group, and the second level's vertical turns into this row,
 * going on to the next row unless this one is the last.
 */
export function childBranchPath(last: boolean, parentLast: boolean): string {
  const middle = BRANCH.item / 2;
  const { lineX, drop, reach, endX } = CHILD_BRANCH;
  const top = middle - drop;
  const curve = `Q${lineX} ${middle} ${lineX + reach} ${middle}H${endX}`;
  const parent = parentLast ? "" : `M${BRANCH.lineX} 0V${branchHeight(false)}`;
  const own = last ? `M${lineX} 0V${top}${curve}` : `M${lineX} 0V${branchHeight(false)}M${lineX} ${top}${curve}`;
  return `${parent}${own}`;
}

/** The 1px between the item and its first row: the second level's line starts at the item's row, not under the gap. */
export function childLeadSvg(color: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CHILD_BRANCH.width}" height="${BRANCH.gap}" viewBox="0 0 ${CHILD_BRANCH.width} ${BRANCH.gap}" fill="none" ` +
    `stroke="${color}" stroke-width="${BRANCH.stroke}"><path d="M${CHILD_BRANCH.lineX} 0V${BRANCH.gap}"/></svg>`
  );
}

/** A second-level piece's SVG in `color`: 50 by 31, and 50 by 30 for the last row when nothing goes on past it. */
export function childBranchSvg(last: boolean, parentLast: boolean, color: string): string {
  const height = branchHeight(last && parentLast);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CHILD_BRANCH.width}" height="${height}" viewBox="0 0 ${CHILD_BRANCH.width} ${height}" fill="none" ` +
    `stroke="${color}" stroke-width="${BRANCH.stroke}" stroke-linecap="round"><path d="${childBranchPath(last, parentLast)}"/></svg>`
  );
}
