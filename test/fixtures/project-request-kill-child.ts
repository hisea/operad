#!/usr/bin/env bun
// A child process for the project request crash test. It asks two questions
// about adding a folder in a bot's chat, takes the person's answer to one, and
// kills itself after the answer is stored and before anything is written.
import { ADD_CHOICE, FakeAdapter, openChats, openProjectQuestions, openStore, PROJECT_TOOLS, REMOVE_CHOICE } from "../../src/index.ts";

const [storePath, home, answered, unanswered, killAt, kind] = process.argv.slice(2);
const kill = (): void => {
  process.kill(process.pid, "SIGKILL");
};
if (storePath === undefined || home === undefined || answered === undefined || unanswered === undefined) {
  process.stderr.write("usage: project-request-kill-child <store> <home> <folder answered> <folder not answered>\n");
  process.exit(2);
}

const store = openStore({ path: storePath, follow: false });
const chats = openChats({ store, adapters: [new FakeAdapter("fake")] });
chats.open({ id: "bot-ada", agent: "fake", folder: home });
openProjectQuestions({
  store,
  chats,
  served: () => [],
  home,
  agentNames: ["fake"],
  log: () => {},
  // Where the process kills itself, for adding or (a sixth argument "remove") for removing:
  // `answered` after the answer is stored, `writing` (the default) after "writing" is stored,
  // `between` after the settings file is written, `written` after projects.json is written.
  ...(killAt === "answered" ? { afterAnswer: kill } : {}),
  ...(killAt === "between" ? { betweenWrites: kill } : {}),
  ...(killAt === "written" ? { afterWrites: kill } : {}),
  ...(killAt === undefined || killAt === "writing" ? { beforeWrite: kill } : {}),
});
const context = {
  store,
  chats,
  served: [],
  grant: { session: "bot:ada", projects: [], createdAt: 0, bot: "ada" },
  home,
  agentNames: ["fake"],
  log: () => {},
};
if (kind === "remove") {
  // `answered` is a project the list holds already; the person agrees to take it out.
  const remove = PROJECT_TOOLS.find((tool) => tool.name === "remove_project");
  if (remove === undefined) throw new Error("no remove_project");
  await remove.run({ project: "answered-folder" }, context);
  const [asked] = (await chats.get("bot-ada"))?.pending ?? [];
  if (asked === undefined) throw new Error("no question");
  await chats.answerQuestion("bot-ada", asked.id, { choices: [REMOVE_CHOICE] });
  process.stderr.write("the project was removed without being killed\n");
  process.exit(3);
}
const add = PROJECT_TOOLS.find((tool) => tool.name === "add_project");
if (add === undefined) throw new Error("no add_project");
await add.run({ folder: unanswered, agent: "fake", model: "m" }, context);
await add.run({ folder: answered, agent: "fake", model: "m", test_command: "true" }, context);
const first = ((await chats.get("bot-ada"))?.pending ?? []).find((question) => question.details?.[0]?.value.endsWith("answered-folder"));
if (first === undefined) throw new Error("no question");
await chats.answerQuestion("bot-ada", first.id, { choices: [ADD_CHOICE] });
process.stderr.write("the project was written without being killed\n");
process.exit(3);
