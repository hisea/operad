// The page Projects alone with ten projects and four people in each, for `nsh test` (App.test.tsx): a button writes how
// many strips of frames turn now, which the test harness cannot see from outside.
import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { OperadClient, Project, TaskSummary } from "../src/api/operad-api";
import { turning } from "./motion";
import { RoomsPage } from "./rooms";

const projects: readonly Project[] = Array.from({ length: 10 }, (_, at) => ({ id: `p${at + 1}`, name: `Room ${at + 1}`, chat: `chat-p${at + 1}`, queues: ["default"], defaultQueue: "default", doneBy: "accept" }));

const tasks: readonly TaskSummary[] = projects.flatMap((project) =>
  Array.from({ length: 4 }, (_, one) => ({
    id: `${project.id}-${one}`,
    owner: { type: "project" as const, id: project.id },
    state: "working" as const,
    step: "work" as const,
    agent: "claude",
    queue: "default",
    chat: `${project.id}-${one}`,
    createdAt: one,
    updatedAt: 1,
  })),
);

const client = {
  listTasks: async () => ({ tasks }),
  listScheduled: async () => ({ scheduled: [] }),
} as unknown as OperadClient;

const counted = signal("");

function App() {
  return (
    <View class="h-full w-full">
      <Button testID="count" onPress={() => counted.set(String(turning.size))}>
        count
      </Button>
      {() => (counted() === "" ? null : <Text testID="counted">{counted()}</Text>)}
      <View class="min-h-0 w-full flex-1">
        <RoomsPage client={client} go={() => undefined} projects={() => projects} inbox={() => undefined} reset={() => 0} />
      </View>
    </View>
  );
}

mount(() => <App />);
