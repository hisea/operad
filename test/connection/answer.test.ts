import { afterAll, describe, expect, test } from "bun:test";
import {
  createSessionToken,
  type ChatEvent,
  type ChatEventStream,
  type Fact,
  type PendingQuestion,
} from "../../src/index.ts";
import { createLocalSession } from "../../src/agents/worker/local.ts";
import { cleanupTempRoots } from "../support.ts";
import { fixture, listen, ok, open, post, refused, runningChat, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

async function nextEvent(stream: ChatEventStream): Promise<ChatEvent> {
  const iterator = stream[Symbol.asyncIterator]();
  const result = await iterator.next();
  if (result.done) throw new Error("the chat stream ended");
  return result.value;
}

async function nextQuestion(stream: ChatEventStream): Promise<PendingQuestion> {
  for (;;) {
    const event = await nextEvent(stream);
    if (event.type === "question") return event.question;
  }
}

async function chatFacts(f: Fixture, chatId: string): Promise<readonly Fact[]> {
  const facts: Fact[] = [];
  for await (const fact of f.store.read({ object: { type: "chat", id: chatId } })) {
    facts.push(fact);
  }
  return facts;
}

describe("waiting questions", () => {
  test("one waiting event for an open question, and a new one for a second question", async () => {
    const f = await fixture();
    const stream = await listen(f);
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    session.ask({
      id: "q1",
      prompt: "Run this command? echo hi",
      choices: [{ label: "allow_once" }, { label: "reject_once" }],
      freeText: true,
    });
    expect(await stream.next()).toEqual({
      content: "Run this command? echo hi",
      meta: { id: task, project: "alpha", state: "working", reason: "waiting" },
    });
    await ok(f, "report_on_task", { task, text: "still waiting" });
    expect(await stream.next()).toEqual({
      content: `${task} "one" reports:\n\nstill waiting`,
      meta: { id: task, project: "alpha", state: "working", reason: "report" },
    });
    session.ask({
      id: "q2",
      prompt: "Which branch?",
      choices: [{ label: "main" }, { label: "feature" }],
      freeText: true,
    });
    expect(await stream.next()).toEqual({
      content: "Which branch?",
      meta: { id: task, project: "alpha", state: "working", reason: "waiting" },
    });
    session.end("done");
    await round;
    stream.close();
    await f.stop();
  });

  test("list_inbox and read_task give the question id", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    const stream = f.chats.stream(task);
    session.ask({ id: "q1", prompt: "Which branch?", freeText: true });
    expect((await nextQuestion(stream)).id).toBe("q1");
    const inbox = (await ok(f, "list_inbox")).inbox as Record<string, unknown>[];
    expect(inbox).toEqual([
      {
        task,
        project: "alpha",
        title: "one",
        queue: "default",
        state: "working",
        step: "work",
        question: "Which branch?",
        question_id: "q1",
        waits_for: "person",
      },
    ]);
    const read = await ok(f, "read_task", { task });
    expect(read.questions).toEqual([{ id: "q1", text: "Which branch?" }]);
    stream.close();
    session.end("done");
    await round;
    await f.stop();
  });

  test("a session that is not the opener gets no event for the question", async () => {
    const f = await fixture();
    const other = createSessionToken(f.store, { session: "other", projects: ["alpha"] }).token;
    const lead = await listen(f);
    const otherStream = await listen(f, other);
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    session.ask({
      id: "q1",
      prompt: "Run this command? echo hi",
      choices: [{ label: "allow_once" }, { label: "reject_once" }],
      freeText: true,
    });
    expect((await lead.next())?.meta).toEqual({
      id: task,
      project: "alpha",
      state: "working",
      reason: "waiting",
    });
    const otherTask = await open(f, "two", other);
    await ok(f, "close_task", { task: otherTask }, other);
    expect(await otherStream.next()).toMatchObject({
      meta: { id: otherTask, project: "alpha", state: "closed", reason: "ended" },
    });
    session.end("done");
    await round;
    lead.close();
    otherStream.close();
    await f.stop();
  });

  test("an open question is not sent again after the opener reconnects", async () => {
    const f = await fixture();
    const first = await listen(f);
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    session.ask({
      id: "q1",
      prompt: "Run this command? echo hi",
      choices: [{ label: "allow_once" }, { label: "reject_once" }],
      freeText: true,
    });
    expect((await first.next())?.meta).toMatchObject({ id: task, reason: "waiting" });
    first.close();
    const second = await listen(f);
    await ok(f, "close_task", { task });
    expect(await second.next()).toMatchObject({
      meta: { id: task, project: "alpha", state: "closed", reason: "ended" },
    });
    session.end("done");
    await round;
    second.close();
    await f.stop();
  });
});

describe("answer_question", () => {
  test("a yes/no permission answer allows or refuses the waiting command", async () => {
    for (const allow of [true, false]) {
      const f = await fixture();
      const decisions: string[] = [];
      f.adapter.start = () =>
        Promise.resolve(
          createLocalSession({
            run: async (io) => {
              if (io.ask === undefined) throw new Error("no ask on the worker");
              const answer = await io.ask({ kind: "command", value: "echo hi", shown: "echo hi" });
              decisions.push(answer.decision);
              io.line({
                type: "result",
                result: "done",
                sessionId: "command-session",
                finalMessage: answer.decision,
              });
              return 0;
            },
          }),
        );
      const task = await open(f, "one");
      f.chats.open({ id: task, agent: "fake", folder: f.root });
      const stream = f.chats.stream(task);
      const round = f.chats.sendMessage(task, { text: "start" });
      const question = await nextQuestion(stream);
      expect(question.prompt).toBe("Run this command? echo hi");
      expect(await ok(f, "answer_question", { task, question: question.id, allow })).toMatchObject({
        task,
        question: question.id,
        answered: true,
      });
      await round;
      expect(decisions).toEqual([allow ? "allow" : "deny"]);
      const answers = (await chatFacts(f, task)).filter((fact) => fact.kind === "chat.question-end");
      expect(answers).toHaveLength(1);
      expect(answers[0]?.payload).toMatchObject({
        id: question.id,
        reason: "answered",
        relayedBy: "lead",
        answer: { choices: [allow ? "allow_once" : "reject_once"] },
      });
      stream.close();
      await f.stop();
    }
  });

  test("a choice answer and a text answer reach the running session", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    const stream = f.chats.stream(task);
    session.ask({
      id: "q1",
      prompt: "Which branch?",
      choices: [{ label: "main" }, { label: "feature" }],
      freeText: true,
    });
    expect((await nextQuestion(stream)).id).toBe("q1");
    expect(
      await ok(f, "answer_question", {
        task,
        question: "q1",
        choice: "feature",
        text: "because",
      }),
    ).toMatchObject({ task, question: "q1", answered: true });
    session.ask({ id: "q2", prompt: "What name?", freeText: true });
    expect((await nextQuestion(stream)).id).toBe("q2");
    expect(
      await ok(f, "answer_question", { task, question: "q2", text: "Cindy" }),
    ).toMatchObject({ task, question: "q2", answered: true });
    expect(session.answers).toEqual([
      { questionId: "q1", answer: { choices: ["feature"], text: "because" } },
      { questionId: "q2", answer: { text: "Cindy" } },
    ]);
    const ends = (await chatFacts(f, task)).filter((fact) => fact.kind === "chat.question-end");
    expect(ends.map((fact) => fact.payload)).toMatchObject([
      { id: "q1", reason: "answered", relayedBy: "lead", answer: { choices: ["feature"], text: "because" } },
      { id: "q2", reason: "answered", relayedBy: "lead", answer: { text: "Cindy" } },
    ]);
    stream.close();
    session.end("done");
    await round;
    await f.stop();
  });

  test("wrong answer kinds are refused before the session sees them", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    const stream = f.chats.stream(task);
    session.ask({
      id: "q1",
      prompt: "Run this command? echo hi",
      choices: [{ label: "allow_once" }, { label: "reject_once" }],
      freeText: true,
    });
    await nextQuestion(stream);
    expect(
      await refused(f, "answer_question", { task, question: "q1", choice: "banana" }),
    ).toContain('does not offer the choice "banana"');
    expect(
      await refused(f, "answer_question", {
        task,
        question: "q1",
        allow: true,
        choice: "allow_once",
      }),
    ).toContain("either allow or a choice");
    session.ask({
      id: "q2",
      prompt: "Which branch?",
      choices: [{ label: "main" }, { label: "feature" }],
      freeText: false,
    });
    await nextQuestion(stream);
    expect(await refused(f, "answer_question", { task, question: "q2", allow: true })).toContain(
      "not a yes/no permission question",
    );
    expect(
      await refused(f, "answer_question", { task, question: "q2", choice: "banana" }),
    ).toContain('does not offer the choice "banana"');
    expect(
      await refused(f, "answer_question", { task, question: "q2", text: "because" }),
    ).toContain("takes no free text");
    session.ask({ id: "q3", prompt: "What name?", freeText: true });
    await nextQuestion(stream);
    expect(
      await refused(f, "answer_question", { task, question: "q3", choice: "main" }),
    ).toContain("takes no choices");
    expect(await refused(f, "answer_question", { task, question: "q3", allow: true })).toContain(
      "not a yes/no permission question",
    );
    session.ask({
      id: "q4",
      prompt: "Proceed?",
      choices: [{ label: "yes" }, { label: "no" }],
      freeText: false,
    });
    await nextQuestion(stream);
    expect(await ok(f, "answer_question", { task, question: "q4", allow: true })).toMatchObject({
      question: "q4",
      answered: true,
    });
    session.ask({
      id: "q5",
      prompt: "Allow?",
      choices: [{ label: "allow_once" }],
      freeText: false,
    });
    await nextQuestion(stream);
    expect(await refused(f, "answer_question", { task, question: "q5", allow: true })).toContain(
      "not a yes/no permission question",
    );
    expect(session.answers).toEqual([{ questionId: "q4", answer: { choices: ["yes"] } }]);
    stream.close();
    session.end("done");
    await round;
    await f.stop();
  });

  test("a question of another task and a session rejection are refused with their messages", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    const otherTask = await open(f, "two");
    const { session, round } = await runningChat(f, task);
    const stream = f.chats.stream(task);
    session.ask({ id: "q1", prompt: "What name?", freeText: true });
    await nextQuestion(stream);
    expect(
      await refused(f, "answer_question", { task: otherTask, question: "q1", text: "x" }),
    ).toContain('there is no open question "q1"');
    session.answerQuestion = () =>
      Promise.reject(new Error("the answer is not allowed\nmore detail"));
    expect(
      await refused(f, "answer_question", { task, question: "q1", text: "x" }),
    ).toBe("the answer is not allowed");
    stream.close();
    session.end("done");
    await round;
    await f.stop();
  });

  test("the chat read back keeps the answer and who relayed it, and the live event names them", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    const stream = f.chats.stream(task);
    session.ask({
      id: "q1",
      prompt: "Which branch?",
      choices: [{ label: "main" }, { label: "feature" }],
      freeText: true,
    });
    expect((await nextQuestion(stream)).id).toBe("q1");
    const ended = nextEvent(stream);
    await ok(f, "answer_question", {
      task,
      question: "q1",
      choice: "feature",
      text: "because",
    });
    expect(await ended).toMatchObject({
      type: "question-end",
      questionId: "q1",
      reason: "answered",
      answer: { choices: ["feature"], text: "because" },
      relayedBy: "lead",
    });
    const chat = await f.chats.get(task);
    expect(chat?.answered).toMatchObject([
      {
        id: "q1",
        prompt: "Which branch?",
        answer: { choices: ["feature"], text: "because" },
        relayedBy: "lead",
      },
    ]);
    const read = await ok(f, "read_task", { task });
    expect(read.answered_questions).toMatchObject([
      {
        id: "q1",
        text: "Which branch?",
        answer: { choices: ["feature"], text: "because" },
        relayed_by: "lead",
      },
    ]);
    expect(read.questions).toEqual([]);
    stream.close();
    session.end("done");
    await round;
    await f.stop();
  });

  test("a caller who is not the opener is refused, and unknown or answered questions are refused", async () => {
    const f = await fixture();
    const other = createSessionToken(f.store, { session: "other", projects: ["alpha"] }).token;
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    const stream = f.chats.stream(task);
    session.ask({ id: "q1", prompt: "Which branch?", freeText: true });
    expect((await nextQuestion(stream)).id).toBe("q1");
    expect(
      await refused(f, "answer_question", { task, question: "q1", text: "main" }, other),
    ).toBe(`only the opener of task "${task}" or a person may answer it`);
    expect(await refused(f, "answer_question", { task, question: "nope", text: "main" })).toContain(
      'there is no open question "nope"',
    );
    await ok(f, "answer_question", { task, question: "q1", text: "main" });
    expect(await refused(f, "answer_question", { task, question: "q1", text: "again" })).toContain(
      'there is no open question "q1"',
    );
    stream.close();
    session.end("done");
    await round;
    await f.stop();
  });

  test("the tool is listed with its schema", async () => {
    const f = await fixture();
    const response = await post(f.server.url, f.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    const body = (await response.json()) as {
      result: {
        tools: {
          name: string;
          inputSchema: {
            type: string;
            properties: Record<string, { type: string }>;
            required: string[];
          };
        }[];
      };
    };
    const tool = body.result.tools.find((item) => item.name === "answer_question");
    expect(tool).toBeDefined();
    expect(tool?.inputSchema.type).toBe("object");
    expect(tool?.inputSchema.required).toEqual(["task", "question"]);
    expect(tool?.inputSchema.properties).toMatchObject({
      task: { type: "string" },
      question: { type: "string" },
      allow: { type: "boolean" },
      choice: { type: "string" },
      text: { type: "string" },
    });
    const init = (await (
      await post(f.server.url, f.token, {
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: {},
      })
    ).json()) as { result: { instructions: string } };
    expect(init.result.instructions).toContain("asks a question");
    expect(init.result.instructions).toContain("answer its question");
    await f.stop();
  });
});
