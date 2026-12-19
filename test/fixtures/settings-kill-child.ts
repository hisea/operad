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
  recordSettingsChange,
  textHash,
} from "../../src/index.ts";

const [storePath, folder, chat, question, home, afterFile] = process.argv.slice(2);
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

const store = openStore({ path: storePath, follow: false });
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
