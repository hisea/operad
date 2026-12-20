#!/usr/bin/env bun
// A child process for the bot proposal restart test. It makes a bot with a
// chat, has the bot propose a change of a memory file, which asks the person,
// and, in the mode "approved", stores the person's answer too; then it is
// killed with the store still open.
import { join } from "node:path";
import {
  APPLY_CHOICE,
  answerProposalWith,
  DECLINE_CHOICE,
  FakeAdapter,
  openBots,
  openChats,
  openProposalQuestions,
  openStore,
  proposalQuestionText,
  proposeMemoryChange,
} from "../../src/index.ts";

const [home, folder, mode] = process.argv.slice(2);
if (home === undefined || folder === undefined || (mode !== "asked" && mode !== "approved")) {
  process.stderr.write("usage: bot-proposal-kill-child <home> <folder> <asked|approved>\n");
  process.exit(2);
}

const store = openStore({ path: join(home, "store.sqlite"), follow: false });
openBots({ store, home }).apply({ id: "helper", name: "Helper", folder, agent: "fake", skillPaths: [] });
const chats = openChats({ store, adapters: [new FakeAdapter("fake")] });
openProposalQuestions({ store, chats, log: () => undefined });
chats.open({ id: "bot-helper", agent: "fake", folder });
const proposal = proposeMemoryChange(store, "helper", [{ path: "topics/tea.md", content: "oolong\n" }], {
  chat: "bot-helper",
});
await chats.ask("bot-helper", {
  id: proposal.id,
  prompt: proposalQuestionText(proposal, undefined, "Helper"),
  choices: [{ label: APPLY_CHOICE }, { label: DECLINE_CHOICE }],
  multiple: false,
  freeText: false,
});
if (mode === "approved") answerProposalWith(store, proposal, true, []);
// The proposal is stored: the child is killed right after, with the store still open.
process.kill(process.pid, "SIGKILL");
