// The page Projects (boards PixelGameRooms and PixelGameRoomsDark), there while the Pixel rooms switch is on: a room
// for each project in the sidebar's order, each the view of pixelroom.tsx with its sign and its line, which open that
// project's room page (roompage.tsx). One read of the tasks of all projects fills them all. Only the rooms in view turn their frames. Sizes and which room is where are
// decided in ../src/logic/rooms.ts.
import { computed, effect, pixelRatio, Scroll, signal, untracked, View } from "nsh";
import type { JSX, ScrollRef } from "nsh/types";
import type { Inbox, OperadClient, Project, TaskSummary } from "../src/api/operad-api";
import { ROOM_SIZE } from "../src/logic/pixelroom";
import { inView, ROOM_GAP, roomColumns, roomsOf, roomsStep } from "../src/logic/rooms";
import { taskIsAsking } from "../src/logic/tasks";
import { WORDS } from "../src/logic/words";
import { followTasks, load, type ChatOrigin, type Route } from "./pages";
import { PixelRoom } from "./pixelroom";
import { useScheduledList } from "./scheduled";
import { LoadFailed, Sheet, Title, Weak } from "./ui";

export interface RoomsPageProps {
  readonly client: OperadClient;
  readonly go: (route: Route) => void;
  /** In the sidebar's order; undefined until the list is read. */
  readonly projects: () => readonly Project[] | undefined;
  /** The inbox the app holds, whose questions name the tasks waiting on the person. */
  readonly inbox: () => Inbox | undefined;
  /** Counts the presses on the sidebar's word while the page is open: each takes the page back to its top. */
  readonly reset: () => number;
}

const FROM: ChatOrigin = { page: "projects" };

/** Where the page was scrolled to, for the way back to it. */
let scrolled = 0;

const sameRows = (a: readonly TaskSummary[], b: readonly TaskSummary[]): boolean => a.length === b.length && a.every((task, at) => task === b[at]);

export function RoomsPage(props: RoomsPageProps): JSX.Element {
  const tasks = load(() => props.client.listTasks(), followTasks());
  // The scheduled tasks themselves are in no list, so in no room; a server without that list has none to leave out.
  const scheduled = useScheduledList(props.client, {});
  const ready = computed((): boolean => tasks.loaded().state === "loaded" && scheduled.loaded().state !== "loading");
  const failed = computed((): string | undefined => {
    const now = tasks.loaded();
    return now.state === "failed" ? now.message : undefined;
  });
  const listed = computed((): readonly Project[] => props.projects() ?? []);
  const rooms = computed(() => {
    const now = tasks.loaded();
    return roomsOf(listed(), now.state === "loaded" ? now.value.tasks : []);
  });
  const askingOf = (task: TaskSummary): boolean => taskIsAsking(task, { inbox: props.inbox() });

  // What is in view: the page's own scroll, and where the grid stands in what scrolls.
  const offset = signal(scrolled);
  const viewport = signal(0);
  const gridTop = signal(0);
  const width = signal(0);
  const scale = computed((): number => (width() === 0 ? 0 : roomsStep(width(), pixelRatio(), listed().length)));
  const sized = computed((): boolean => scale() !== 0);
  let scroll: ScrollRef | undefined;
  let restored = false;
  effect(() => {
    if (!ready() || scale() === 0 || restored) return;
    restored = true;
    if (scrolled > 0) scroll?.scrollTo({ y: scrolled, animated: false });
  });
  let lastReset = untracked(props.reset);
  effect(() => {
    const tick = props.reset();
    if (tick === lastReset) return;
    lastReset = tick;
    scrolled = 0;
    offset.set(0);
    scroll?.scrollTo({ y: 0, animated: false });
  });

  function Room(room: { readonly project: Project }): JSX.Element {
    const { project } = room;
    const name = project.name ?? project.id;
    const top = signal(0);
    const height = signal(0);
    const moving = computed((): boolean => inView(gridTop() + top(), height(), offset(), viewport()));
    const own = computed((): readonly TaskSummary[] => rooms().get(project.id) ?? [], { equals: sameRows });
    return (
      <View
        testID={`rooms:${project.id}`}
        role="group"
        accessibilityLabel={name}
        style={{ width: ROOM_SIZE.width * scale() }}
        onLayout={({ bounds }) => {
          top.set(bounds.origin.y);
          height.set(bounds.size.height);
        }}
      >
        <PixelRoom
          times={scale}
          project={project.id}
          name={() => name}
          tasks={own}
          templates={() => scheduled.ids()}
          asking={askingOf}
          moving={moving}
          onOpen={(task) => props.go({ page: "chat", chat: task.chat, from: FROM })}
          onSign={() => props.go({ page: "room", project: project.id, name, from: FROM })}
        />
      </View>
    );
  }

  return (
    <Sheet>
      <Scroll
        ref={(el) => {
          scroll = el;
        }}
        testID="rooms-scroll"
        class="flex-1 min-h-0"
        contentClass="w-full px-[calc(var(--u)*40)] pt-[calc(var(--u)*28)] pb-[calc(var(--u)*32)]"
        onLayout={({ bounds }) => viewport.set(bounds.size.height)}
        onScroll={(event) => {
          scrolled = event.offset.y;
          offset.set(event.offset.y);
        }}
      >
        <Title text={WORDS.projects} />
        <View
          class="mt-[calc(var(--u)*20)] w-full"
          onLayout={({ bounds }) => {
            gridTop.set(bounds.origin.y);
            width.set(bounds.size.width);
          }}
        >
          {() => {
            const message = failed();
            if (message !== undefined) return <LoadFailed text={message} onRetry={tasks.reload} />;
            if (props.projects() !== undefined && listed().length === 0) return <Weak text={WORDS.empty} />;
            // The rooms stay while their size changes.
            if (!ready() || !sized()) return <Weak text="…" />;
            const columns = computed(() => roomColumns(width(), scale()));
            return (
              <View
                testID="rooms-grid"
                class="flex-row flex-wrap items-start"
                style={{ columnGap: ROOM_GAP.column, rowGap: ROOM_GAP.row, width: columns() * ROOM_SIZE.width * scale() + (columns() - 1) * ROOM_GAP.column }}
              >
                {listed().map((project) => untracked(() => <Room project={project} />))}
              </View>
            );
          }}
        </View>
      </Scroll>
    </Sheet>
  );
}
