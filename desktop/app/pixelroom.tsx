// The pixel room of a project (boards PixelGameProject and PixelGameRooms; desktop/design/pixel/README.md): the
// Pixel rooms switch as a signal, and one view of a room that a page uses with a project's tasks. What is in the room
// is decided by ../src/logic/pixelroom.ts; this only draws its list, at the size the page gives (../src/logic/rooms.ts),
// never smoothed. The page Projects (rooms.tsx) draws the view for each project and a project's room page
// (roompage.tsx) for one. The pictures are copies of those of desktop/design/pixel, as an app ships only files of
// its own folder; the choice is kept by pixelroomchoice.ts. The frames are a native keyframe loop, not a timer.
import { computed, Image, signal, Text, View } from "nsh";
import type { ImageAsset } from "nsh";
import { Button } from "nsh/base";
import type { JSX } from "nsh/types";
import type { TaskSummary } from "../src/api/operad-api";
import { NO_SEATS, pixelRoom, ROOM_SIZE, ROOM_SLOTS, type RoomPicture, type RoomSeats, type RoomThing } from "../src/logic/pixelroom";
import { STATE_WORDS, WORDS } from "../src/logic/words";
import { frameShift } from "./motion";
import claude from "./room/agent-claude.png";
import codex from "./room/agent-codex.png";
import other from "./room/agent-other.png";
import pi from "./room/agent-pi.png";
import bell from "./room/bell-rings.png";
import machine from "./room/desk-machine.png";
import failed from "./room/folder-failed.png";
import waits from "./room/folder-waits.png";
import pile1 from "./room/pile-1.png";
import pile2 from "./room/pile-2.png";
import pile3 from "./room/pile-3.png";
import empty from "./room/room.png";

/** Whether the switch is on. */
export const pixelRooms = signal<boolean>(false);

const PICTURES: Readonly<Record<RoomPicture, ImageAsset>> = {
  "agent-claude": claude,
  "agent-codex": codex,
  "agent-pi": pi,
  "agent-other": other,
  "desk-machine": machine,
  "pile-1": pile1,
  "pile-2": pile2,
  "pile-3": pile3,
  "folder-waits": waits,
  "folder-failed": failed,
  "bell-rings": bell,
};

// Who sits where in each project's room, so that a task keeps its desk when its page is left and opened again.
const seats = new Map<string, RoomSeats>();

export interface PixelRoomProps {
  readonly project: string;
  readonly name: () => string;
  /** The project's tasks of every state, as its list answers. */
  readonly tasks: () => readonly TaskSummary[];
  readonly templates: () => ReadonlySet<string>;
  readonly asking: (task: TaskSummary) => boolean;
  readonly onOpen: (task: TaskSummary) => void;
  /** A press on the sign or on a thing that is no task's. The sign is the button the keyboard and the screen reader get for it. */
  readonly onSign: () => void;
  /** The size it is drawn at, in times its own pixels; 0 until the page knows it, and then only the line is drawn. */
  readonly times: () => number;
  /** Told the height of the line under the room, with the space above it. */
  readonly onUnder?: (height: number) => void;
  /** Whether the frames may turn; absent, they may. A room out of view stands. */
  readonly moving?: () => boolean;
}

const PICTURE_STYLE = { imageRendering: "pixelated" } as const;
const HIDDEN = "no-hide-descendants";

const sameThing = (a: RoomThing | undefined, b: RoomThing | undefined): boolean =>
  a === b ||
  (a !== undefined && b !== undefined && a.picture === b.picture && a.left === b.left && a.top === b.top && a.task?.id === b.task?.id && a.task?.title === b.task?.title && a.task?.chat === b.task?.chat);

/** Four frames side by side that turn while the app is seen; with less motion the first one stands. */
function Frames(props: { readonly thing: RoomThing; readonly scale: number; readonly moving?: (() => boolean) | undefined }) {
  const { thing, scale } = props;
  const cell = thing.width * scale;
  const x = frameShift(cell, thing.moves === "machine" ? "machine" : "person", props.moving);
  return (
    <View testID={`room-frames:${thing.slot}`} style={{ width: cell * 4, height: thing.height * scale, transform: [{ translateX: x }] }}>
      <Image testID={`room-picture:${thing.slot}`} src={PICTURES[thing.picture]} style={{ ...PICTURE_STYLE, width: cell * 4, height: thing.height * scale }} />
    </View>
  );
}

function Thing(props: {
  readonly thing: RoomThing;
  readonly scale: number;
  readonly onOpen: (task: TaskSummary) => void;
  readonly onSign: () => void;
  readonly moving?: (() => boolean) | undefined;
}) {
  const { thing, scale } = props;
  const at = { position: "absolute", left: thing.left * scale, top: thing.top * scale, width: thing.width * scale, height: thing.height * scale } as const;
  const task = thing.task;
  if (task === undefined) {
    const picture = <Image testID={`room-picture:${thing.slot}`} src={PICTURES[thing.picture]} style={{ ...PICTURE_STYLE, width: at.width, height: at.height }} />;
    // By the pointer alone: the keyboard and the screen reader have the sign's button.
    return (
      <Button testID={`room:${thing.slot}`} focusable={false} importantForAccessibility={HIDDEN} onPress={props.onSign} style={at}>
        {picture}
      </Button>
    );
  }
  // A person is a button named by its task; the machine desk is pressed by the pointer alone.
  const person = thing.person === true;
  return (
    <Button
      testID={`room:${thing.slot}`}
      accessibilityLabel={person ? (task.title ?? task.id) : null}
      focusable={person}
      importantForAccessibility={person ? "yes" : HIDDEN}
      onPress={() => props.onOpen(task)}
      style={at}
      class="overflow-hidden focus-visible:ring-2 focus-visible:ring-now"
    >
      <Frames thing={thing} scale={scale} moving={props.moving} />
    </Button>
  );
}

// The sign's colours belong to the picture and do not follow the theme. It grows with the room, its text 13 pt at 2
// times and never under 12, and not with the interface scale.
function Sign(props: { readonly name: () => string; readonly scale: number; readonly onPress: () => void }) {
  const { scale } = props;
  // The place is apart from the board, so the keyboard's focus ring is not under the board's own shadow.
  const place = { position: "absolute", left: 19 * scale, top: 12 * scale, height: 15 * scale, maxWidth: 72 * scale } as const;
  const side = 6 * scale - 2;
  const size = Math.max(12, Math.round(6.5 * scale));
  // A line that stays inside the board's edges.
  const line = Math.min(Math.round(size * 1.23), 13 * scale);
  return (
    <Button testID="room-sign" accessibilityLabel={props.name()} onPress={props.onPress} style={place} class="focus-visible:ring-2 focus-visible:ring-now">
      <View
        testID="room-board"
        class="h-full justify-center"
        style={{
          paddingHorizontal: side,
          backgroundColor: "#EBD3A2",
          borderWidth: scale,
          borderColor: "#3E2A2E",
          boxShadow: `inset 0 ${-scale}px 0 #C9A66E, inset 0 ${scale}px 0 #F6E6C2`,
        }}
      >
        <Text testID="room-name" allowFontScaling={false} class="line-clamp-1" style={{ color: "#3E2A2E", fontSize: size, lineHeight: line, fontWeight: "600" }}>
          {props.name()}
        </Text>
      </View>
    </Button>
  );
}

/** One project's room and the line under it. */
export function PixelRoom(props: PixelRoomProps): JSX.Element {
  const room = computed(() => {
    const now = pixelRoom(props.tasks(), { asking: props.asking, templates: props.templates() }, seats.get(props.project) ?? NO_SEATS);
    seats.set(props.project, now.seats);
    return now;
  });
  const slots = ROOM_SLOTS.map((slot) => computed(() => room().things.find((thing) => thing.slot === slot), { equals: sameThing }));
  const counts = computed(() => room().counts, {
    equals: (a, b) => a?.queued === b?.queued && a?.working === b?.working && a?.pending === b?.pending && (a === undefined) === (b === undefined),
  });
  return (
    <View testID="pixel-room" style={{ width: props.times() === 0 ? "100%" : ROOM_SIZE.width * props.times() }}>
      {() => {
        const times = props.times();
        if (times === 0) return null;
        return (
          <View testID="room-picture" class="overflow-hidden" style={{ width: ROOM_SIZE.width * times, height: ROOM_SIZE.height * times, borderRadius: 6 * times }}>
            <View importantForAccessibility={HIDDEN} style={{ position: "absolute", left: 0, top: 0 }}>
              <Image testID="room-empty" src={empty} style={{ ...PICTURE_STYLE, width: ROOM_SIZE.width * times, height: ROOM_SIZE.height * times }} />
            </View>
            <Sign name={props.name} scale={times} onPress={props.onSign} />
            {slots.map((slot) => () => {
              const thing = slot();
              return thing === undefined ? null : <Thing thing={thing} scale={times} onOpen={props.onOpen} onSign={props.onSign} moving={props.moving} />;
            })}
          </View>
        );
      }}
      <View class="pt-[calc(var(--u)*8)]" onLayout={({ bounds }) => props.onUnder?.(bounds.size.height)}>
      {() => {
        const now = counts();
        return (
          <View testID="room-line" class="flex-row gap-[calc(var(--u)*16)]">
            {now === undefined ? (
              <Text class="text-(length:--fs-ui-13) leading-[calc(var(--u)*20)] text-mid">{WORDS.noTaskYet}</Text>
            ) : (
              (["queued", "working", "pending"] as const).map((state) => (
                <Text testID={`room-count:${state}`} class="text-(length:--fs-ui-13) leading-[calc(var(--u)*20)] text-mid">
                  {STATE_WORDS[state]} <Text class="font-medium text-ink">{String(now[state])}</Text>
                </Text>
              ))
            )}
          </View>
        );
      }}
      </View>
    </View>
  );
}
