import { useState, type ReactNode } from "react";
import type { InboxItem, TaskState, TaskSummary } from "../../api/operad-api";
import { STATE_WORDS, WORDS } from "../../shared/words";
import { LoadedView, PageHead, QuestionCard, TaskActions, TaskLine, useLoad, type PageProps } from "../ui";

/** The projects; each opens its chat or its tasks. */
export function ProjectsPage(props: PageProps): ReactNode {
  const { loaded } = useLoad((signal) => props.client.listProjects(signal), "projects");
  return (
    <div className="page">
      <PageHead title={WORDS.projects} />
      <LoadedView loaded={loaded}>
        {({ projects }) =>
          projects.length === 0 ? (
            <p className="muted">{WORDS.empty}</p>
          ) : (
            <ul className="rows">
              {projects.map((project) => (
                <li key={project.id} className="row">
                  <button type="button" className="link row-title" onClick={() => props.go({ page: "chat", chat: project.chat })}>
                    {project.name ?? project.id}
                  </button>
                  <span className="muted">
                    {WORDS.queue}: {project.defaultQueue}
                  </span>
                  <div className="buttons">
                    <button type="button" onClick={() => props.go({ page: "chat", chat: project.chat })}>
                      {WORDS.chat}
                    </button>
                    <button type="button" onClick={() => props.go({ page: "tasks", project: project.id })}>
                      {WORDS.tasks}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )
        }
      </LoadedView>
    </div>
  );
}

/** The bots; each opens its chat. */
export function BotsPage(props: PageProps): ReactNode {
  const { loaded } = useLoad((signal) => props.client.listBots(signal), "bots");
  return (
    <div className="page">
      <PageHead title={WORDS.bots} />
      <LoadedView loaded={loaded}>
        {({ bots }) =>
          bots.length === 0 ? (
            <p className="muted">{WORDS.empty}</p>
          ) : (
            <ul className="rows">
              {bots.map((bot) => (
                <li key={bot.id} className="row">
                  <button type="button" className="link row-title" onClick={() => props.go({ page: "chat", chat: bot.chat })}>
                    {bot.name}
                  </button>
                  <span className="muted">
                    {bot.agent}
                    {bot.model === undefined ? "" : ` · ${bot.model}`}
                  </span>
                  <div className="buttons">
                    <button type="button" onClick={() => props.go({ page: "tasks", bot: bot.id })}>
                      {WORDS.tasks}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )
        }
      </LoadedView>
    </div>
  );
}

const FILTERS: readonly (TaskState | "all")[] = ["all", "pending", "working", "queued", "done", "closed"];

/** Tasks, of every project and bot or of one, with their state, reason or step, and actions. */
export function TasksPage(props: PageProps & { readonly project?: string; readonly bot?: string }): ReactNode {
  const [filter, setFilter] = useState<TaskState | "all">("all");
  const query = {
    ...(props.project === undefined ? {} : { project: props.project }),
    ...(props.bot === undefined ? {} : { bot: props.bot }),
    ...(filter === "all" ? {} : { state: filter }),
  };
  const { loaded, set } = useLoad((signal) => props.client.listTasks(query, signal), JSON.stringify(query));
  const replace = (tasks: readonly TaskSummary[], changed: TaskSummary): void =>
    set({ tasks: tasks.map((task) => (task.id === changed.id ? changed : task)) });
  const owner = props.project ?? props.bot;
  return (
    <div className="page">
      <PageHead title={owner === undefined ? WORDS.tasks : `${WORDS.tasks} · ${owner}`}>
        <div className="filters" role="tablist">
          {FILTERS.map((state) => (
            <button
              key={state}
              type="button"
              role="tab"
              aria-selected={filter === state}
              className={filter === state ? "chosen" : ""}
              onClick={() => setFilter(state)}
            >
              {state === "all" ? WORDS.allTasks : STATE_WORDS[state]}
            </button>
          ))}
        </div>
      </PageHead>
      <LoadedView loaded={loaded}>
        {({ tasks }) =>
          tasks.length === 0 ? (
            <p className="muted">{WORDS.empty}</p>
          ) : (
            <ul className="rows">
              {[...tasks].reverse().map((task) => (
                <li key={task.id} className="row task-row" aria-label={task.title ?? task.id}>
                  <TaskLine task={task} onOpen={() => props.go({ page: "chat", chat: task.chat })} />
                  <span className="muted">
                    {WORDS.queue}: {task.queue}
                    {task.model === undefined ? "" : ` · ${WORDS.model}: ${task.model}`}
                  </span>
                  <TaskActions task={task} client={props.client} onChange={(changed) => replace(tasks, changed)} />
                </li>
              ))}
            </ul>
          )
        }
      </LoadedView>
    </div>
  );
}

function itemKey(item: InboxItem): string {
  if (item.kind === "task") return `task:${item.task.id}`;
  if (item.kind === "login") return `login:${item.url}`;
  return `question:${item.chat}:${item.question.id}`;
}

/** The inbox: pending tasks and the questions agents ask, answered here. */
export function InboxPage(
  props: PageProps & { readonly onCount?: (count: number) => void; readonly openInboxLink?: (item: string) => void },
): ReactNode {
  const { loaded, set } = useLoad(async (signal) => {
    const inbox = await props.client.readInbox(signal);
    props.onCount?.(inbox.items.length);
    return inbox;
  }, "inbox");
  const without = (items: readonly InboxItem[], key: string): void => {
    const left = items.filter((item) => itemKey(item) !== key);
    set({ items: left });
    props.onCount?.(left.length);
  };
  return (
    <div className="page">
      <PageHead title={WORDS.inbox} />
      <LoadedView loaded={loaded}>
        {({ items }) =>
          items.length === 0 ? (
            <p className="muted">{WORDS.empty}</p>
          ) : (
            <ul className="rows">
              {items.map((item) => (
                <li key={itemKey(item)} className="row inbox-row">
                  {item.kind === "login" ? (
                    <>
                      <p className="question-text">{item.prompt}</p>
                      <div className="buttons">
                        <button type="button" disabled={props.openInboxLink === undefined} onClick={() => props.openInboxLink?.(item.kind)}>
                          {WORDS.openLink}
                        </button>
                      </div>
                    </>
                  ) : item.kind === "task" ? (
                    <>
                      <TaskLine task={item.task} onOpen={() => props.go({ page: "chat", chat: item.task.chat })} />
                      <TaskActions
                        task={item.task}
                        client={props.client}
                        onChange={(task) => {
                          if (task.state === "pending") set({ items: items.map((entry) => (itemKey(entry) === itemKey(item) ? { kind: "task", task } : entry)) });
                          else without(items, itemKey(item));
                        }}
                      />
                    </>
                  ) : (
                    <>
                      {item.task === undefined ? null : (
                        <TaskLine task={item.task} onOpen={() => props.go({ page: "chat", chat: item.chat })} />
                      )}
                      {item.task === undefined ? (
                        <button type="button" className="link" onClick={() => props.go({ page: "chat", chat: item.chat })}>
                          {WORDS.chat}
                        </button>
                      ) : null}
                      <QuestionCard
                        chat={item.chat}
                        question={item.question}
                        client={props.client}
                        onAnswered={() => without(items, itemKey(item))}
                      />
                    </>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </LoadedView>
    </div>
  );
}
