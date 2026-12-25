/** The question before a trigger's command runs, and the doctor's line for each trigger. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APPLY_CHOICE, DECLINE_CHOICE, openTriggerQuestions, shownCommand } from "../../src/connection/index.ts";
import { triggerLine } from "../../src/connection/doctor-triggers.ts";
import type { Bot } from "../../src/index.ts";
import { manualClock } from "../manual-clock.ts";
import { makeProject, openWorld } from "../fixtures/runner-world.ts";
import { listing, runsOf, setEvents, triggerSettings, writeBriefs } from "../fixtures/trigger-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

const closers: (() => Promise<void>)[] = [];
afterAll(cleanupTempRoots);
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function world(withBot = true) {
  const root = await tempRoot();
  const folder = join(root, "p");
  mkdirSync(folder);
  const run = listing(root);
  makeProject(folder, triggerSettings({ run }));
  writeBriefs(folder);
  setEvents(root, [1]);
  const bot: Bot = { id: "ada", name: "Ada", folder: root, ownFolder: root, agent: "fake", skillPaths: [], createdAt: 0, updatedAt: 0 };
  const clock = manualClock();
  const w = openWorld({ root, clock, follow: false });
  closers.push(async () => {
    await w.runner.stop();
    w.store.close();
  });
  const questions = openTriggerQuestions({
    store: w.store,
    chats: w.runner.chats,
    served: () => w.runner.served,
    bots: () => (withBot ? [bot] : []),
    home: join(root, "home"),
    log: (line) => w.logged.push(line),
    approved: () => w.runner.tick(),
  });
  const pending = () => (withBot ? w.runner.chats.pending("bot-ada").catch(() => []) : Promise.resolve([]));
  const asked = async () => {
    await questions.check();
    const [question] = await pending();
    if (question === undefined) throw new Error("no question");
    return question;
  };
  const answer = (id: string, choice: string, relayedBy?: string) =>
    w.runner.chats.answerQuestion("bot-ada", id, { choices: [choice] }, ...(relayedBy === undefined ? [] : [{ relayedBy }]));
  const line = () =>
    triggerLine({
      storePath: join(root, "store.sqlite"),
      project: "p",
      projectPath: folder,
      name: "news",
      trigger: w.project().settings().triggers?.["news"] ?? { run, kind: "triage", everyMinutes: 10, mostPerHour: 5 },
      hasBot: withBot,
      ago: () => "3m",
    });
  const tick = async (): Promise<void> => {
    clock.advance(600_000);
    w.runner.tick();
    await w.runner.triggersSettled();
  };
  return { ...w, root, folder, run, questions, pending, asked, answer, line, tick };
}

describe("the question about a trigger's command", () => {
  test("it shows the command and folder, is asked once, and a yes runs it", async () => {
    const w = await world();
    await w.tick();
    expect(runsOf(w.root)).toBe(0);
    expect(w.line()).toEqual({ state: "off", detail: "needs your yes: answer in the inbox" });
    const question = await w.asked();
    expect(question.prompt).toContain('trigger "news" of the project p');
    expect(question.details).toEqual([
      { label: "Command", value: w.run },
      { label: "Folder", value: w.folder },
    ]);
    await w.questions.check();
    expect(await w.pending()).toHaveLength(1);

    expect(await w.answer(question.id, APPLY_CHOICE)).toBe(true);
    await w.runner.triggersSettled();
    expect(runsOf(w.root)).toBe(1);
    expect(w.line()).toEqual({ state: "ok", detail: "last ran 3m ago, opened 0 tasks" });
    setEvents(w.root, [1, 2]);
    await w.tick();
    expect(w.line().detail).toBe("last ran 3m ago, opened 1 task");
    await w.questions.check();
    expect(await w.pending()).toHaveLength(0);
  });

  test("only a person answers it", async () => {
    const w = await world();
    const question = await w.asked();
    expect(await w.answer(question.id, APPLY_CHOICE, "lead")).toBe(false);
    await w.tick();
    expect(runsOf(w.root)).toBe(0);
  });

  test("a no is kept until the command changes", async () => {
    const w = await world();
    await w.answer((await w.asked()).id, DECLINE_CHOICE);
    await w.questions.check();
    await w.tick();
    expect(await w.pending()).toHaveLength(0);
    expect(runsOf(w.root)).toBe(0);
    expect(w.line().detail).toContain("you said no");

    writeFileSync(join(w.folder, ".operad", "project.json"), JSON.stringify(triggerSettings({ run: `${w.run}; true` })));
    w.project().applySettings({ ...w.project().settings(), triggers: { news: { run: `${w.run}; true`, kind: "triage", everyMinutes: 10, mostPerHour: 5 } } });
    expect((await w.asked()).details?.[0]?.value).toBe(`${w.run}; true`);
  });

  test("with no bot nothing is asked, and the doctor's line fails", async () => {
    const w = await world(false);
    await w.questions.check();
    await w.tick();
    expect(runsOf(w.root)).toBe(0);
    expect(w.line().state).toBe("failed");
  });

  test("a failed run is a failed line", async () => {
    const w = await world();
    await w.answer((await w.asked()).id, APPLY_CHOICE);
    await w.runner.triggersSettled();
    writeFileSync(join(w.root, "events"), "");
    w.project().applySettings({ ...w.project().settings(), triggers: { news: { run: "exit 2", kind: "triage", everyMinutes: 1, mostPerHour: 5 } } });
    await w.answer((await w.asked()).id, APPLY_CHOICE);
    await w.tick();
    expect(w.line()).toEqual({ state: "failed", detail: "failed 3m ago: exit code 2; opened 0 tasks" });
  });

  test("a character that would not show is written as its number", () => {
    expect(shownCommand("a\u202Eb\u0007\n\tc")).toBe("a\\u{202e}b\\u{0007}\n\tc");
  });
});
