#!/usr/bin/env bun
/**
 * A child process for the settings change crash test. It takes the person's
 * answer to a settings question it asks itself through the chats module and kills itself
 * after the question is recorded as answered and before the file is written,
 * or at the point `killAt` names. With a bot, the change is that bot's own.
 */
import { readFileSync } from "node:fs";
import {
  APPLY_CHOICE,
  DECLINE_CHOICE,
  FakeAdapter,
  openChats,
  openProjects,
  openSettingsQuestions,
  openStore,
  recordSettingsChange,
  textHash,
  type Store,
} from "../../src/index.ts";

const [storePath, folder, chat, question, home, afterFile, killAt, bot, choice = APPLY_CHOICE] = process.argv.slice(2);
if (
  storePath === undefined ||
  folder === undefined ||
  chat === undefined ||
  question === undefined ||
  home === undefined ||
  afterFile === undefined
) {
  process.stderr.write("usage: settings-kill-child <store> <folder> <chat> <question> <home> <file with the text after>\n");
  process.exit(2);
}

const opened = openStore({ path: storePath, follow: false });
const die = (): void => {
  process.kill(process.pid, "SIGKILL");
};
// With `answer-end` the child is killed the moment the answer's write returns,
// before anything else runs: the question's end must already be in that write.
// With `ended` it is killed once the change is marked written and before the bot
// is told, and with `told` the moment the message that tells it is stored.
const store: Store = new Proxy(opened, {
  get(target, key) {
    if (key === "update" && (killAt === "answer-end" || killAt === "ended")) {
      return (...args: Parameters<Store["update"]>) => {
        const changed = target.update(...args);
        const here = killAt === "answer-end" || args[3] === "projects:settings-change-applied";
        if (changed && args[0] === "settings-change" && here) die();
        return changed;
      };
    }
    if (key === "append" && killAt === "told") {
      return (...args: Parameters<Store["append"]>) => {
        const result = target.append(...args);
        if (args[0].some((fact) => fact.kind === "projects:settings-change-told")) die();
        return result;
      };
    }
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  },
});
const chats = openChats({ store, adapters: [new FakeAdapter("fake")] });
const projects = openProjects({ store, projectPath: folder, projectId: "p", home });
openSettingsQuestions({
  store,
  chats,
  served: () => [{ id: "p", projects }],
  log: () => {},
  ...(killAt === undefined || killAt === "before-write" ? { beforeWrite: die } : {}),
});
recordSettingsChange(store, {
  id: question,
  project: "p",
  chat,
  ...(bot === undefined ? {} : { bot }),
  beforeHash: textHash(readFileSync(`${folder}/.operad/project.json`, "utf8")),
  after: readFileSync(afterFile, "utf8"),
});
await chats.ask(chat, { id: question, prompt: "Change?", choices: [{ label: APPLY_CHOICE }, { label: DECLINE_CHOICE }] });
await chats.answerQuestion(chat, question, { choices: [choice] });
process.stderr.write("the change was written without being killed\n");
process.exit(3);
