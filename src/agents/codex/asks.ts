/**
 * What `codex app-server` asks while a turn runs: its own questions, which go
 * to a person as a form, and whether a call may run, which the access profile
 * judges and may ask a person about.
 */

import { liveAccess, summarizeCall, type AccessProfile } from "../access/index.ts";
import type { GrantTracker, SessionRuntime } from "../runtime/session.ts";
import type { CallAnswer, CallQuestion } from "../worker/io.ts";
import { answerFor, askQuestions, isSkipped } from "../runtime/question-form.ts";
import { decideAccess } from "./access.ts";
import {
  personQuestions,
  type AppServerPermissionRequest,
  type AppServerQuestion,
  type AppServerQuestionAnswers,
  type AppServerQuestionRequest,
} from "./app-server.ts";

/** What the answers of one run are given by. */
export interface CodexAsks {
  readonly runtime: SessionRuntime;
  readonly profile: AccessProfile;
  readonly cwd: string;
  readonly secrets: readonly string[];
  readonly grants: GrantTracker;
  /** The session a question is asked in; null before codex opened one. */
  readonly session: () => string | null;
}

function holdsSecret(secrets: readonly string[], values: readonly string[]): boolean {
  return secrets.some((secret) => secret.length > 0 && values.some((value) => value.includes(secret)));
}

/** Every word of a question a person would read. */
function wordsOf(question: AppServerQuestion): readonly string[] {
  return [
    question.id,
    question.question,
    question.header ?? "",
    ...(question.options ?? []).flatMap((option) => [option.label, option.description ?? ""]),
  ];
}

function emptyAnswers(questions: readonly AppServerQuestion[]): AppServerQuestionAnswers {
  return Object.fromEntries(questions.map((question) => [question.id, []]));
}

/**
 * Codex's questions as one form for a person. A secret question, one that
 * holds a secret value and one of a background run are answered empty and never
 * asked. Undefined when the wait ended: the program is being ended.
 */
export async function answerQuestions(
  asks: CodexAsks,
  request: AppServerQuestionRequest,
): Promise<AppServerQuestionAnswers | undefined> {
  const secret = emptyAnswers(request.questions.filter((question) => question.isSecret === true));
  if (liveAccess(asks.profile).background === true) return { ...secret, ...emptyAnswers(request.questions) };
  const asked = personQuestions(request);
  if (holdsSecret(asks.secrets, asked.flatMap(wordsOf))) return { ...secret, ...emptyAnswers(asked) };
  const form = askQuestions(
    asked.map((question) => ({
      id: question.id,
      text: question.question,
      ...(question.header === undefined ? {} : { header: question.header }),
      ...(question.options === undefined ? {} : { choices: question.options }),
      freeText: true,
    })),
  );
  if (form.length === 0) return secret;
  const got = await asks.runtime.askForm({ questions: form, session: asks.session() });
  if (got.decision === "stop") return undefined;
  const answers: Record<string, readonly string[]> = { ...secret };
  for (const [index, question] of form.entries()) {
    const answer = answerFor(got.answers, question.id);
    answers[asked[index]?.id ?? question.id] = isSkipped(answer)
      ? []
      : [...(answer?.choices ?? []), ...(answer?.text === undefined ? [] : [answer.text])];
  }
  return answers;
}

/** Asks a person about one call, unless its words hold a secret. */
async function askCall(asks: CodexAsks, question: CallQuestion): Promise<CallAnswer> {
  const { profile, cwd, secrets } = asks;
  const input = question.tool === "edit" ? { path: question.value } : { command: question.value };
  const shown =
    summarizeCall(liveAccess(profile), question.tool ?? "bash", input, cwd, { secrets, forQuestion: true }) ??
    question.shown ??
    question.value;
  if (holdsSecret(secrets, [question.value, shown])) {
    return { decision: "deny", reason: "the call holds a secret value, so nobody is asked about it" };
  }
  return await asks.runtime.askCall({
    kind: question.kind,
    value: question.value,
    ...(question.tool === undefined ? {} : { tool: question.tool }),
    ...(question.outward === undefined ? {} : { outward: question.outward }),
    shown,
    session: asks.session(),
  });
}

/** Whether the profile, or a person it asks, lets one call run. */
export async function allowsCall(asks: CodexAsks, permission: AppServerPermissionRequest): Promise<boolean> {
  const { profile, cwd, secrets, grants } = asks;
  const decision = await decideAccess(
    liveAccess(profile),
    permission.method,
    permission.params,
    permission.item,
    cwd,
    {
      useGrant: (waitId) => grants.use(waitId),
      ask: (question) => askCall(asks, question),
      shown: (call) =>
        summarizeCall(liveAccess(profile), call.tool, call.input, cwd, {
          secrets,
          keepLines: true,
          forQuestion: true,
        }) ?? call.tool,
    },
  );
  return decision.allow;
}
