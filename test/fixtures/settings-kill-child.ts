#!/usr/bin/env bun
/**
 * A child process for the settings change crash test. It takes the person's
 * answer to a settings question it asks itself through the chats module and kills itself
 * after the question is recorded as answered and before the file is written.
 */
import { readFileSync } from "node:fs";
import {
  APPLY_CHOICE,
  FakeAdapter,
  openChats,
  openProjects,
  openSettingsQuestions,
  openStore,
  QUESTION_END_FACT,
  recordSettingsChange,
  textHash,
  type AppendOptions,
  type NewFact,
  type Store,
} from "../../src/index.ts";

const [storePath, folder, chat, question, home, afterFile, killAt] = process.argv.slice(2);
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
// With `answer-end` the child also kills itself the moment anything appends the
// question's end on its own: the answer and its end must already be one write.
const store: Store = new Proxy(opened, {
  get(target, key) {
    if (key === "append" && killAt === "answer-end") {
      return (facts: readonly NewFact[], options?: AppendOptions) => {
        if (facts.some((fact) => fact.kind === QUESTION_END_FACT)) process.kill(process.pid, "SIGKILL");
        return target.append(facts, options);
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
  beforeWrite: () => {
    process.kill(process.pid, "SIGKILL");
  },
});
recordSettingsChange(store, {
  id: question,
  project: "p",
  chat,
  beforeHash: textHash(readFileSync(`${folder}/.operad/project.json`, "utf8")),
  after: readFileSync(afterFile, "utf8"),
});
await chats.ask(chat, { id: question, prompt: "Change?", choices: [{ label: APPLY_CHOICE }] });
await chats.answerQuestion(chat, question, { choices: [APPLY_CHOICE] });
process.stderr.write("the change was written without being killed\n");
process.exit(3);
