// A project's room page, there while the Pixel rooms switch is on (desktop/design/pixel/README.md): the way back, the
// project's name, and its one room with its line (the view of pixelroom.tsx) in the middle of the space that is left,
// as large as fits both ways. Where not even 1 time fits, the page scrolls. Sizes are decided in ../src/logic/rooms.ts.
import { computed, pixelRatio, Scroll, signal, View } from "nsh";
import type { JSX } from "nsh/types";
import type { Inbox, OperadClient, TaskSummary } from "../src/api/operad-api";
import { ROOM_SIZE } from "../src/logic/pixelroom";
import { roomPlace } from "../src/logic/rooms";
import { taskIsAsking } from "../src/logic/tasks";
import { followTasks, LinkBack, load, type Back, type ChatOrigin, type Route } from "./pages";
import { PixelRoom } from "./pixelroom";
import { interfaceScale } from "./scale";
import { useScheduledList } from "./scheduled";
import { LoadFailed, Sheet, Title, Weak } from "./ui";

export interface RoomPageProps {
  readonly client: OperadClient;
  readonly go: (route: Route) => void;
  readonly project: string;
  readonly name: () => string;
  readonly back?: Back | undefined;
  /** Where the page was opened from, which a task opened here comes back through. */
  readonly from: ChatOrigin;
  /** The inbox the app holds, whose questions name the tasks waiting on the person. */
  readonly inbox: () => Inbox | undefined;
}

/** The space under the page's content, in design points: what its class below says. */
const BOTTOM = 32;

export function RoomPage(props: RoomPageProps): JSX.Element {
  const tasks = load(() => props.client.listTasks({ project: props.project }), followTasks({ project: props.project }));
  // The scheduled tasks themselves are in no list, so in no room.
  const scheduled = useScheduledList(props.client, { project: props.project });
  const ready = computed((): boolean => tasks.loaded().state === "loaded" && scheduled.loaded().state !== "loading");
  const failed = computed((): string | undefined => {
    const now = tasks.loaded();
    return now.state === "failed" ? now.message : undefined;
  });
  const own = (): readonly TaskSummary[] => {
    const now = tasks.loaded();
    return now.state === "loaded" ? now.value.tasks : [];
  };

  const viewport = signal(0);
  const top = signal(0);
  const width = signal(0);
  const under = signal(0);
  const place = computed(() =>
    width() === 0 || viewport() === 0 || under() === 0
      ? undefined
      : roomPlace(width(), viewport() - top() - (BOTTOM * interfaceScale()) / 100, under(), pixelRatio()),
  );
  const times = computed((): number => place()?.times ?? 0);
  const origin = (): ChatOrigin => ({ page: "room", project: props.project, name: props.name(), from: props.from });

  return (
    <Sheet>
      <Scroll
        testID="room-scroll"
        class="flex-1 min-h-0"
        contentClass="w-full px-[calc(var(--u)*32)] pt-[calc(var(--u)*24)] pb-[calc(var(--u)*32)]"
        onLayout={({ bounds }) => viewport.set(bounds.size.height)}
      >
        <View class="flex-row flex-wrap items-center gap-[calc(var(--u)*20)]">
          <LinkBack back={props.back} />
          <Title text={props.name()} />
        </View>
        <View
          testID="room-space"
          class="mt-[calc(var(--u)*16)] w-full"
          style={{ height: place()?.height ?? "auto" }}
          onLayout={({ bounds }) => {
            top.set(bounds.origin.y);
            width.set(bounds.size.width);
          }}
        >
          {() => {
            const message = failed();
            if (message !== undefined) return <LoadFailed text={message} onRetry={tasks.reload} />;
            if (!ready()) return <Weak text="…" />;
            return (
              <View style={{ left: place()?.left ?? 0, top: place()?.top ?? 0, width: times() === 0 ? "100%" : ROOM_SIZE.width * times() }}>
                <PixelRoom
                  project={props.project}
                  name={props.name}
                  tasks={own}
                  templates={() => scheduled.ids()}
                  asking={(task) => taskIsAsking(task, { inbox: props.inbox() })}
                  times={times}
                  onUnder={(height) => under.set(height)}
                  onOpen={(task) => props.go({ page: "chat", chat: task.chat, from: origin() })}
                  onSign={() => props.go({ page: "project", project: props.project, name: props.name(), from: origin() })}
                />
              </View>
            );
          }}
        </View>
      </Scroll>
    </Sheet>
  );
}
