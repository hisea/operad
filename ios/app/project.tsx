// A project's page (board Project): its chat, the one of the opened page, with Chat and Tasks as text tabs. The
// Tasks are the project's own, listed as the Tasks page lists them. The tab in view is kept for the chat, so
// a task opened from the Tasks tab comes back to it.
import { effect, signal } from "nsh";
import type { Connection } from "./connection";
import type { Opened } from "./inbox";
import { TaskPage, type ProjectTabs } from "./task";
import { TasksPage } from "./tasks";

const remembered = new Map<string, "chat" | "tasks">();

export function ProjectPage(props: {
  readonly connection: Connection;
  readonly opened: Opened;
  readonly onBack: () => void;
  readonly onOpen: (opened: Opened) => void;
  /** Opens a task above this page, with the way back to it. */
  readonly onOpenAbove: (opened: Opened) => void;
  /** Whether no page is open over this one. */
  readonly active: () => boolean;
}) {
  const { opened } = props;
  const tab = signal<"chat" | "tasks">(remembered.get(opened.chat) ?? "chat");
  effect(() => {
    remembered.set(opened.chat, tab());
  });
  const tabs: ProjectTabs = {
    tab,
    tasks: () => (
      <TasksPage
        connection={props.connection}
        active={() => tab() === "tasks"}
        scope={opened.owner === undefined ? {} : { project: opened.owner.id }}
        from={opened.title}
        onOpen={props.onOpenAbove}
      />
    ),
  };
  return <TaskPage connection={props.connection} opened={opened} onBack={props.onBack} onOpen={props.onOpen} onOpenAbove={props.onOpenAbove} tabs={tabs} active={props.active} />;
}
