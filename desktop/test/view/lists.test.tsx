import { afterEach, describe, expect, test } from "bun:test";
import { appears, button, cleanup, fireEvent, render, screen, text } from "./dom";
import { OperadApiError, type TaskSummary } from "../../src/api/operad-api";
import { BotsPage, ProjectsPage, TasksPage } from "../../src/mainview/pages/lists";
import type { Route } from "../../src/mainview/ui";
import { bot, fakeClient, project, task } from "./fake";

afterEach(() => cleanup());

function router(): { readonly go: (route: Route) => void; readonly routes: Route[] } {
  const routes: Route[] = [];
  return { go: (route) => routes.push(route), routes };
}

describe("the projects page", () => {
  test("lists the projects and opens a project's chat and tasks", async () => {
    const fake = fakeClient({ listProjects: async () => ({ projects: [project()] }) });
    const { go, routes } = router();
    render(<ProjectsPage client={fake.client} go={go} />);
    fireEvent.click(await button("Web site"));
    fireEvent.click(await button("Chat"));
    fireEvent.click(await button("Tasks"));
    expect(routes).toEqual([
      { page: "chat", chat: "chat-web" },
      { page: "chat", chat: "chat-web" },
      { page: "tasks", project: "web" },
    ]);
  });

  test("shows the server's refusal", async () => {
    const fake = fakeClient({ listProjects: async () => Promise.reject(new OperadApiError(401, "this request has no valid token")) });
    render(<ProjectsPage client={fake.client} go={() => undefined} />);
    expect(await text("this request has no valid token")).toBeDefined();
  });
});

describe("the bots page", () => {
  test("lists the bots with their agent and model, and opens a bot's chat", async () => {
    const fake = fakeClient({ listBots: async () => ({ bots: [bot()] }) });
    const { go, routes } = router();
    render(<BotsPage client={fake.client} go={go} />);
    expect(await text("claude · sonnet")).toBeDefined();
    fireEvent.click(await button("Mail bot"));
    fireEvent.click(await button("Tasks"));
    expect(routes).toEqual([
      { page: "chat", chat: "chat-mail" },
      { page: "tasks", bot: "mail" },
    ]);
  });
});

describe("the tasks page", () => {
  const tasks: readonly TaskSummary[] = [
    task({ id: "t-queued", title: "Queued one", state: "queued", reason: "waits for 261217-bbbb", chat: "c-q" }),
    task({ id: "t-working", title: "Working one", state: "working", step: "check", reason: undefined, chat: "c-w" }),
    task({ id: "t-pending", title: "Pending one", state: "pending", reason: "waits to be accepted", chat: "c-p" }),
  ];

  test("shows each task's state, the reason beside queued and pending, the step beside working", async () => {
    const fake = fakeClient({ listTasks: async () => ({ tasks }) });
    render(<TasksPage client={fake.client} go={() => undefined} />);
    expect(await text("waits for 261217-bbbb")).toBeDefined();
    expect(screen.getByText("Running checks")).toBeDefined();
    expect(screen.getByText("waits to be accepted")).toBeDefined();
    const row = screen.getByRole("listitem", { name: "Pending one" });
    expect(row.textContent).toContain("Pending");
  });

  test("each action calls its request and shows the task the server answers", async () => {
    const fake = fakeClient({
      listTasks: async () => ({ tasks }),
      doneTask: async (id) => task({ id, title: "Pending one", state: "done", reason: undefined }),
      runChecksAgain: async (id) => task({ id, title: "Pending one", state: "pending", reason: "checks run again" }),
      moveTaskToFront: async (id) => task({ id, title: "Queued one", state: "queued", reason: "first in its queue" }),
      closeTask: async (id) => task({ id, title: "Working one", state: "closed", reason: undefined }),
    });
    render(<TasksPage client={fake.client} go={() => undefined} />);
    const pending = await appearsRow("Pending one");
    fireEvent.click(await button("Run checks again", pending));
    expect((await fake.next("runChecksAgain")).args[0]).toBe("t-pending");
    fireEvent.click(await button("Done", await appearsRow("Pending one")));
    expect((await fake.next("doneTask")).args.slice(0, 2)).toEqual(["t-pending", {}]);
    fireEvent.click(await button("Move to front", await appearsRow("Queued one")));
    expect((await fake.next("moveTaskToFront")).args[0]).toBe("t-queued");
    expect(await text("first in its queue")).toBeDefined();
    fireEvent.click(await button("Close", await appearsRow("Working one")));
    expect((await fake.next("closeTask")).args[0]).toBe("t-working");
    expect(await rowSays("Working one", "Closed")).toBe(true);
  });

  test("a refused Done that a person may confirm asks once more and sends the confirmation", async () => {
    let refused = false;
    const fake = fakeClient({
      listTasks: async () => ({ tasks: [tasks[2] ?? task()] }),
      doneTask: async (id, body) => {
        if (!refused) {
          refused = true;
          throw new OperadApiError(409, `task "${id}" has not passed its checks on the latest work; a person can confirm to merge it without them`);
        }
        expect(body).toEqual({ pastFailedChecks: true });
        return task({ id, state: "done", reason: undefined });
      },
    });
    render(<TasksPage client={fake.client} go={() => undefined} />);
    fireEvent.click(await button("Done"));
    expect(await text(/has not passed its checks/)).toBeDefined();
    fireEvent.click(await button("Done anyway"));
    await fake.next("doneTask");
    expect((await fake.next("doneTask")).args[1]).toEqual({ pastFailedChecks: true });
  });

  test("a state filter reads only the tasks in that state", async () => {
    const fake = fakeClient({ listTasks: async () => ({ tasks }) });
    render(<TasksPage client={fake.client} go={() => undefined} project="web" />);
    expect((await fake.next("listTasks")).args[0]).toEqual({ project: "web" });
    fireEvent.click(await appearsTab("Pending"));
    expect((await fake.next("listTasks")).args[0]).toEqual({ project: "web", state: "pending" });
  });

  test("a task's title opens its chat", async () => {
    const fake = fakeClient({ listTasks: async () => ({ tasks }) });
    const { go, routes } = router();
    render(<TasksPage client={fake.client} go={go} />);
    fireEvent.click(await button("Working one"));
    expect(routes).toEqual([{ page: "chat", chat: "c-w" }]);
  });
});

function appearsRow(name: string): Promise<HTMLElement> {
  return appears(() => screen.queryAllByRole("listitem", { name })[0]);
}

function appearsTab(name: string): Promise<HTMLElement> {
  return appears(() => screen.queryAllByRole("tab", { name })[0]);
}

/** Resolves once the row named `name` says `value`. */
function rowSays(name: string, value: string): Promise<true> {
  return appears(() => (screen.queryAllByRole("listitem", { name })[0]?.textContent?.includes(value) === true ? true : undefined));
}
