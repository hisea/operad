// The pages with pixel rooms (desktop/design/pixel/README.md): the page Projects with the rooms of all projects and the
// page of one project's room. Plain logic: how large a room is drawn and where, whose tasks are in which room, how many
// stand side by side, and which are in view and so may move. app/rooms.tsx and app/roompage.tsx draw them.
import type { TaskSummary } from "../api/operad-api";
import { ROOM_SIZE } from "./pixelroom";

/** The space between two rooms, in points (the board). */
export const ROOM_GAP = { column: 40, row: 28 } as const;

/**
 * The size a room is drawn at, in times its own pixels: the largest that fits `width` by `height` points and is no more
 * than `most`, never below 1. It goes in halves where one point is an even number of screen pixels (`ratio`), as only
 * there is a half step sharp, and else in whole steps.
 */
export function roomStep(width: number, height: number, ratio: number, most = Number.POSITIVE_INFINITY): number {
  const step = ratio % 2 === 0 ? 0.5 : 1;
  const fits = Math.min(width / ROOM_SIZE.width, height / ROOM_SIZE.height, most);
  return Math.max(1, Math.floor(fits / step) * step);
}

/** How many rooms drawn at `times` stand side by side in `width` points; at least one. */
export function roomColumns(width: number, times: number): number {
  return Math.max(1, Math.floor((width + ROOM_GAP.column) / (ROOM_SIZE.width * times + ROOM_GAP.column)));
}

/**
 * The size of the rooms on the page with all of them, `width` points wide: 2 times at most. Where 2 fits and half steps
 * are sharp, the one of 2 and 1.5 whose columns (no more than there are `projects`) fill more of the width, and 2 when
 * both fill the same.
 */
export function roomsStep(width: number, ratio: number, projects: number): number {
  const largest = roomStep(width, Number.POSITIVE_INFINITY, ratio, 2);
  if (largest !== 2 || roomStep(width, Number.POSITIVE_INFINITY, ratio, 1.5) !== 1.5) return largest;
  const filled = (times: number): number => {
    const columns = Math.min(projects, roomColumns(width, times));
    return columns * ROOM_SIZE.width * times + (columns - 1) * ROOM_GAP.column;
  };
  return filled(1.5) > filled(2) ? 1.5 : 2;
}

/** Where the one room of a page stands in the space left for it, all in points. */
export interface RoomPlace {
  readonly times: number;
  readonly left: number;
  readonly top: number;
  /** The height of the space: more than what was left where the room does not fit, so the page scrolls. */
  readonly height: number;
}

/**
 * The room as large as fits `width` by `height` with the line `under` it, and in the middle of that space, on whole
 * screen pixels.
 */
export function roomPlace(width: number, height: number, under: number, ratio: number): RoomPlace {
  const times = roomStep(width, height - under, ratio);
  const onPixel = (length: number): number => Math.floor(Math.max(0, length) * ratio) / ratio;
  const all = ROOM_SIZE.height * times + under;
  return { times, left: onPixel((width - ROOM_SIZE.width * times) / 2), top: onPixel((height - all) / 2), height: Math.max(height, all) };
}

/** Whether any of a thing from `top`, `height` high, is in a viewport `viewport` high scrolled by `offset`. */
export function inView(top: number, height: number, offset: number, viewport: number): boolean {
  return top + height > offset && top < offset + viewport;
}

/** Each project's tasks, in the order of the projects given (the sidebar's); a bot's tasks are in no room. */
export function roomsOf(projects: readonly { readonly id: string }[], tasks: readonly TaskSummary[]): ReadonlyMap<string, readonly TaskSummary[]> {
  const rooms = new Map<string, TaskSummary[]>(projects.map((project) => [project.id, []]));
  for (const task of tasks) {
    if (task.owner.type === "project") rooms.get(task.owner.id)?.push(task);
  }
  return rooms;
}
