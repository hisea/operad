// The pixel room of a project (boards PixelGameProject and PixelGameRooms; desktop/design/pixel/README.md): the
// Pixel rooms switch as a signal, and one view of a room that a page uses with a project's tasks. What is in the room
// is decided by ../src/logic/pixelroom.ts; this only draws its list, at 2 times or, where there is no room for that,
// at 1 time, never smoothed. The pictures are copies of those of desktop/design/pixel, as an app ships only files of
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
}

const PICTURE_STYLE = { imageRendering: "pixelated" } as const;
const HIDDEN = "no-hide-descendants";

const sameThing = (a: RoomThing | undefined, b: RoomThing | undefined): boolean =>
  a === b ||
  (a !== undefined && b !== undefined && a.picture === b.picture && a.left === b.left && a.top === b.top && a.task?.id === b.task?.id && a.task?.title === b.task?.title && a.task?.chat === b.task?.chat);

/** Four frames side by side that turn while the app is seen; with less motion the first one stands. */
function Frames(props: { readonly thing: RoomThing; readonly scale: number }) {
  const { thing, scale } = props;
  const cell = thing.width * scale;
  const x = frameShift(cell, thing.moves === "machine" ? "machine" : "person");
  return (
    <View testID={`room-frames:${thing.slot}`} style={{ width: cell * 4, height: thing.height * scale, transform: [{ translateX: x }] }}>
      <Image testID={`room-picture:${thing.slot}`} src={PICTURES[thing.picture]} style={{ ...PICTURE_STYLE, width: cell * 4, height: thing.height * scale }} />
    </View>
  );
}

function Thing(props: { readonly thing: RoomThing; readonly scale: number; readonly onOpen: (task: TaskSummary) => void }) {
  const { thing, scale } = props;
  const at = { position: "absolute", left: thing.left * scale, top: thing.top * scale, width: thing.width * scale, height: thing.height * scale } as const;
  const task = thing.task;
  if (task === undefined) {
    return (
      <View testID={`room:${thing.slot}`} importantForAccessibility={HIDDEN} style={at}>
        <Image testID={`room-picture:${thing.slot}`} src={PICTURES[thing.picture]} style={{ ...PICTURE_STYLE, width: at.width, height: at.height }} />
      </View>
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
      <Frames thing={thing} scale={scale} />
    </Button>
  );
}

// The sign's colours belong to the picture and do not follow the theme.
function Sign(props: { readonly name: () => string; readonly scale: number }) {
  const { scale } = props;
  return (
    <View
      testID="room-sign"
      importantForAccessibility={HIDDEN}
      style={{
        position: "absolute",
        left: 19 * scale,
        top: 12 * scale,
        height: 15 * scale,
        maxWidth: 72 * scale,
        paddingHorizontal: scale === 2 ? 10 : 4,
        justifyContent: "center",
        backgroundColor: "#EBD3A2",
        borderWidth: scale,
        borderColor: "#3E2A2E",
        boxShadow: `inset 0 ${-scale}px 0 #C9A66E, inset 0 ${scale}px 0 #F6E6C2`,
      }}
    >
      <Text testID="room-name" class="line-clamp-1" style={{ color: "#3E2A2E", fontSize: scale === 2 ? 13 : 12, lineHeight: scale === 2 ? 16 : 13, fontWeight: "600" }}>
        {props.name()}
      </Text>
    </View>
  );
}

/** The room as a project's page takes it: whether the switch is on, and the view. */
export interface ProjectRoom {
  readonly on: () => boolean;
  readonly view: (props: PixelRoomProps) => JSX.Element;
}

/** One project's room and the line under it. */
export function PixelRoom(props: PixelRoomProps): JSX.Element {
  const width = signal(0);
  // Never another size than these two.
  const scale = computed((): number => (width() === 0 ? 0 : width() >= ROOM_SIZE.width * 2 ? 2 : 1));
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
    <View testID="pixel-room" class="mt-[calc(var(--u)*16)] w-full" onLayout={({ bounds }) => width.set(bounds.size.width)}>
      {() => {
        const times = scale();
        if (times === 0) return null;
        return (
          <View testID="room-picture" class="overflow-hidden" style={{ width: ROOM_SIZE.width * times, height: ROOM_SIZE.height * times, borderRadius: 6 * times }}>
            <View importantForAccessibility={HIDDEN} style={{ position: "absolute", left: 0, top: 0 }}>
              <Image testID="room-empty" src={empty} style={{ ...PICTURE_STYLE, width: ROOM_SIZE.width * times, height: ROOM_SIZE.height * times }} />
            </View>
            <Sign name={props.name} scale={times} />
            {slots.map((slot) => () => {
              const thing = slot();
              return thing === undefined ? null : <Thing thing={thing} scale={times} onOpen={props.onOpen} />;
            })}
          </View>
        );
      }}
      {() => {
        const now = counts();
        return (
          <View testID="room-line" class="mt-[calc(var(--u)*8)] flex-row gap-[calc(var(--u)*16)]">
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
  );
}
