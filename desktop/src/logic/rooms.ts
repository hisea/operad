// The page Projects (desktop/design/boards/PixelGameRooms): the rooms of all projects. Plain logic: whose tasks are in
// which room, how large a room is drawn and how many stand side by side, and which are in view and so may move.
// app/rooms.tsx draws it.
import type { TaskSummary } from "../api/operad-api";
import { ROOM_SIZE } from "./pixelroom";

/** The space between two rooms, in points (the board). */
export const ROOM_GAP = { column: 40, row: 28 } as const;

/** A room is drawn at 2 times where that fits and else at 1 time: never another size. */
export function roomScale(width: number): 1 | 2 {
  return width >= ROOM_SIZE.width * 2 ? 2 : 1;
}

/** How many rooms stand side by side in `width` points; at least one. */
export function roomColumns(width: number): number {
  const room = ROOM_SIZE.width * roomScale(width);
  return Math.max(1, Math.floor((width + ROOM_GAP.column) / (room + ROOM_GAP.column)));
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
