// A project's room page alone with four people, for `nsh test` (App.test.tsx) and for measuring what its frames cost:
// a button writes how many strips of frames turn now, which the test harness cannot see from outside.
import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { OperadClient, TaskSummary } from "../src/api/operad-api";
import { turning } from "./motion";
import { RoomPage } from "./roompage";

const tasks: readonly TaskSummary[] = Array.from({ length: 4 }, (_, one) => ({
  id: `p1-${one}`,
  owner: { type: "project" as const, id: "p1" },
  state: "working" as const,
  step: "work" as const,
  agent: "claude",
  queue: "default",
  chat: `p1-${one}`,
  createdAt: one,
  updatedAt: 1,
}));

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
        <RoomPage client={client} go={() => undefined} project="p1" name={() => "Room 1"} from={{ page: "projects" }} inbox={() => undefined} />
      </View>
    </View>
  );
}

mount(() => <App />);
