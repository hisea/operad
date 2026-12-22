import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { noteLine, taskReasonLine } from "../../src/connection/lines.ts";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture, toAcceptance } from "./http-support.ts";

afterAll(cleanupTempRoots);

interface Source {
  readonly path: string;
  readonly file: ts.SourceFile;
}

const SOURCE_DIRS = ["src/tasks", "src/projects", "src/connection", "src/bots"] as const;
const EXCLUDED_SOURCES = new Set(["src/connection/lines.ts"]);
const REASON_ARGUMENTS = new Map<string, number>([
  ["reviewWait", 1],
  ["stepFailed", 1],
  ["prepareFailed", 1],
  ["checkFailed", 1],
  ["applyCheckWaiting", 1],
  ["agentLinkFinished", 3],
  ["reviewRestoredWait", 2],
  ["waitingForReview", 2],
  ["setWaitReason", 3],
  ["checkAgain", 4],
  ["releaseReviewed", 1],
]);
const REASON_HELPER_EXTRA = new Set(["execFailureLine", "workerNodeDoesNotAnswer", "workerNodeCouldNotTake"]);
const LINE_HELPERS = new Set(["reviewEndedLine", "changedLine", "told", "toldOf"]);

let cachedSources: readonly Source[] | undefined;

function sources(): readonly Source[] {
  if (cachedSources !== undefined) return cachedSources;
  const paths: string[] = [];
  const read = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) read(path);
      else if (entry.name.endsWith(".ts") && !EXCLUDED_SOURCES.has(path)) paths.push(path);
    }
  };
  for (const dir of SOURCE_DIRS) read(dir);
  cachedSources = paths.map((path) => ({
    path,
    file: ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS),
  }));
  return cachedSources;
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function calleeName(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)) return callee.name.text;
  return undefined;
}

function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return undefined;
}

function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression;
  }
  return current;
}

function enclosingFunction(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current !== undefined) {
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isFunctionExpression(current) ||
      ts.isArrowFunction(current) ||
      ts.isMethodDeclaration(current)
    ) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
}

function enclosingFunctionName(node: ts.Node): string | undefined {
  const fn = enclosingFunction(node);
  if (fn === undefined) return undefined;
  if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name !== undefined && ts.isIdentifier(fn.name)) {
    return fn.name.text;
  }
  const parent = fn.parent;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  return undefined;
}

function isParameter(node: ts.Identifier): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current !== undefined) {
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isFunctionExpression(current) ||
      ts.isArrowFunction(current) ||
      ts.isMethodDeclaration(current)
    ) {
      return current.parameters.some((parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === node.text);
    }
    current = current.parent;
  }
  return false;
}

function topLevelVariable(source: ts.SourceFile, name: string): ts.Expression | undefined {
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name && declaration.initializer !== undefined) {
        return declaration.initializer;
      }
    }
  }
  return undefined;
}

function localVariable(node: ts.Identifier): ts.Expression | undefined {
  const source = node.getSourceFile();
  const fn = enclosingFunction(node);
  if (fn !== undefined) {
    let found: ts.Expression | undefined;
    walk(fn, (item) => {
      if (
        found === undefined &&
        ts.isVariableDeclaration(item) &&
        ts.isIdentifier(item.name) &&
        item.name.text === node.text &&
        item.initializer !== undefined
      ) {
        found = item.initializer;
      }
    });
    if (found !== undefined) return found;
  }
  return topLevelVariable(source, node.text);
}

function functionNode(name: string): ts.FunctionLikeDeclaration | undefined {
  for (const source of sources()) {
    let found: ts.FunctionLikeDeclaration | undefined;
    walk(source.file, (node) => {
      if (found !== undefined) return;
      if (
        (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) &&
        node.name !== undefined &&
        ts.isIdentifier(node.name) &&
        node.name.text === name
      ) {
        found = node;
        return;
      }
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === name &&
        node.initializer !== undefined &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
      ) {
        found = node.initializer;
      }
    });
    if (found !== undefined) return found;
  }
  return undefined;
}

const SAMPLES: Readonly<Record<string, string>> = {
  "PROJECT_SETTINGS_FILE": ".operad/project.json",
  "task.owner.id": "alpha",
  "task.rules.queue": "q",
  "task.model ?? \"\"": "m",
  "task.state": "pending",
  "startDueAt(task) ?? now": "1000",
  "open.kind": "code",
  "link.kind": "code",
  "kind": "code",
  "main": "main",
  "queue": "q",
  "agent": "claude",
  "first": "claude",
  "detail": "waiting for claude: 1 of 1 session in use",
  "list": "a, b",
  "failure": "boom",
  "why": "boom",
  "fails": "2",
  "majorRounds": "2",
  "skippedCount": "2",
  "next": "1000",
  "now": "1000",
  "name": "linux",
  "review.id": "r1",
  "task.id": "t1",
  "outcome.failed": "boom",
  "path": "/tmp/tkrs",
  "task": "t7",
  "proposed": "2 proposals",
  "expired": "",
  "also": "",
  "record.path": "/tmp/tkrs",
  "record.project": "tkrs",
  "result.why": "changed",
  "what.toLowerCase()": "added",
  "context.grant.session": "lead",
  "question.server": "files",
  "server.name": "files",
  "outsideText(off, mask, 200).replace(/[.]+$/, \"\")": "it could not be started",
  "outsideText(messageOf(error), mask, 200)": "boom",
  "NOTES[outcome]": "Changed .operad/project.json.",
  "waiting.join(\", \")": "t1",
  "closed.join(\", \")": "t1",
  "listed.slice(0, 3).join(\", \")": "one.txt",
  "paths.join(\", \")": "a.md",
  "changed.slice(0, 3).join(\", \")": "a.txt",
  "named.join(\", \")": "a",
  "missing.join(\", \")": "API_KEY",
};

function sampleExpression(expression: ts.Expression): string {
  const node = unwrap(expression);
  const source = node.getSourceFile();
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text;
    for (const span of node.templateSpans) {
      text += sampleExpression(span.expression) + span.literal.text;
    }
    return text;
  }
  const text = node.getText(source).replace(/\s+/g, " ");
  if (Object.prototype.hasOwnProperty.call(SAMPLES, text)) return SAMPLES[text] ?? "";
  if (ts.isConditionalExpression(node)) return sampleExpression(node.whenTrue);
  if (ts.isIdentifier(node)) {
    if (isParameter(node)) return "x";
    const initializer = localVariable(node);
    if (initializer !== undefined && initializer !== node) return sampleExpression(initializer);
  }
  if (text.endsWith(".id")) return "t1";
  if (text.endsWith(".state")) return "pending";
  if (text.endsWith(".kind")) return "code";
  if (text.endsWith(".queue")) return "q";
  if (text.endsWith(".owner.id")) return "alpha";
  if (text.includes("join(\", \")")) return "a, b";
  if (text.includes("toLowerCase()")) return "added";
  if (text.startsWith("startDueAt(") || text === "next" || text === "now") return "1000";
  if (text.includes("messageOf(") || text.includes("outsideText(")) return "x";
  if (ts.isElementAccessExpression(node)) {
    const object = unwrap(node.expression);
    if (ts.isIdentifier(object)) {
      const initializer = localVariable(object);
      if (initializer !== undefined && ts.isObjectLiteralExpression(initializer)) {
        for (const property of initializer.properties) {
          if (ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer)) return property.initializer.text;
        }
      }
    }
  }
  if (ts.isCallExpression(node)) {
    const name = calleeName(node);
    if (name !== undefined && LINE_HELPERS.has(name)) {
      const templates = functionReturnTemplates(name, new Set());
      if (templates[0] !== undefined) return templates[0];
    }
  }
  return "x";
}

function returnTemplates(fn: ts.FunctionLikeDeclaration, seen: Set<string>): readonly string[] {
  if (fn.body === undefined) return [];
  const templates: string[] = [];
  const read = (node: ts.Node): void => {
    if (node !== fn && ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression !== undefined) {
      templates.push(...expressionTemplates(node.expression, seen));
      return;
    }
    ts.forEachChild(node, read);
  };
  read(fn.body);
  return templates;
}

function functionReturnTemplates(name: string, seen: Set<string>): readonly string[] {
  if (seen.has(name)) return [];
  const fn = functionNode(name);
  return fn === undefined ? [] : returnTemplates(fn, new Set([...seen, name]));
}

function expressionTemplates(expression: ts.Expression, seen: Set<string>): readonly string[] {
  const node = unwrap(expression);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
    return [sampleExpression(node)];
  }
  if (ts.isConditionalExpression(node)) {
    return [...expressionTemplates(node.whenTrue, seen), ...expressionTemplates(node.whenFalse, seen)];
  }
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
  ) {
    return [...expressionTemplates(node.left, seen), ...expressionTemplates(node.right, seen)];
  }
  if (ts.isIdentifier(node)) {
    if (node.text === "undefined" || isParameter(node)) return [];
    const initializer = localVariable(node);
    if (initializer === undefined || initializer === node) return [];
    return expressionTemplates(initializer, seen);
  }
  if (ts.isPropertyAccessExpression(node)) {
    const root = unwrap(node.expression);
    if (ts.isIdentifier(root)) {
      const initializer = localVariable(root);
      if (initializer !== undefined && ts.isObjectLiteralExpression(initializer)) {
        for (const property of initializer.properties) {
          if (
            ts.isPropertyAssignment(property) &&
            propertyName(property.name) === node.name.text
          ) {
            return expressionTemplates(property.initializer, seen);
          }
        }
      }
    }
    return [];
  }
  if (ts.isElementAccessExpression(node)) {
    const object = unwrap(node.expression);
    if (ts.isIdentifier(object)) {
      const initializer = localVariable(object);
      if (initializer !== undefined && ts.isObjectLiteralExpression(initializer)) {
        return initializer.properties.flatMap((property) =>
          ts.isPropertyAssignment(property) ? expressionTemplates(property.initializer, seen) : [],
        );
      }
    }
    return [];
  }
  if (ts.isCallExpression(node)) {
    const name = calleeName(node);
    return name !== undefined && LINE_HELPERS.has(name) ? functionReturnTemplates(name, seen) : [];
  }
  return [];
}

function reasonArgument(
  expression: ts.Expression,
  sourcePath: string,
  add: (template: string) => void,
  problems: string[],
  seen: Set<ts.Node>,
): void {
  const node = unwrap(expression);
  if (seen.has(node)) return;
  seen.add(node);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
    add(sampleExpression(node));
    return;
  }
  if (node.kind === ts.SyntaxKind.UndefinedKeyword) return;
  if (ts.isIdentifier(node)) {
    if (node.text === "undefined" || isParameter(node)) return;
    const initializer = localVariable(node);
    if (initializer !== undefined && initializer !== node) reasonArgument(initializer, sourcePath, add, problems, seen);
    return;
  }
  if (ts.isConditionalExpression(node)) {
    reasonArgument(node.whenTrue, sourcePath, add, problems, seen);
    reasonArgument(node.whenFalse, sourcePath, add, problems, seen);
    return;
  }
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
  ) {
    reasonArgument(node.left, sourcePath, add, problems, seen);
    reasonArgument(node.right, sourcePath, add, problems, seen);
    return;
  }
  if (ts.isCallExpression(node)) {
    const text = node.getText(node.getSourceFile()).replace(/\s+/g, " ");
    if (/\bmessageOf\s*\(/.test(text)) {
      problems.push(`${sourcePath}: raw error without a frame: ${text}`);
      return;
    }
    const name = calleeName(node);
    if (name !== undefined && (name.endsWith("Reason") || REASON_HELPER_EXTRA.has(name))) {
      for (const template of functionReturnTemplates(name, new Set())) add(template);
    }
  }
}

function sourceLineTemplates(): { readonly reasons: readonly string[]; readonly chats: readonly string[]; readonly problems: readonly string[] } {
  const reasons = new Set<string>();
  const chats = new Set<string>();
  const problems: string[] = [];
  const addReason = (template: string): void => {
    reasons.add(template);
  };
  const addChat = (template: string): void => {
    chats.add(template);
  };
  const addChatExpression = (expression: ts.Expression): void => {
    for (const template of expressionTemplates(expression, new Set())) addChat(template);
  };
  const reasonProperty = (property: ts.PropertyAssignment, sourcePath: string, seen: Set<ts.Node>): void => {
    reasonArgument(property.initializer, sourcePath, addReason, problems, seen);
  };
  for (const source of sources()) {
    walk(source.file, (node) => {
      if (ts.isCallExpression(node)) {
        const name = calleeName(node);
        if (name !== undefined) {
          const index = REASON_ARGUMENTS.get(name);
          if (index !== undefined) {
            const argument = node.arguments[index];
            if (argument !== undefined) reasonArgument(argument, source.path, addReason, problems, new Set());
          }
          if (name === "changeTask" || name === "chainFailed") {
            for (const argument of node.arguments) {
              if (!ts.isObjectLiteralExpression(argument)) continue;
              for (const property of argument.properties) {
                if (ts.isPropertyAssignment(property) && propertyName(property.name) === "reason") {
                  reasonProperty(property, source.path, new Set());
                }
              }
            }
          }
          if (name === "note") {
            const argument = node.arguments[1];
            if (argument !== undefined) addChatExpression(argument);
          }
          if ((name === "tellBot" && ts.isIdentifier(node.expression)) || (name === "tell" && source.path === "src/connection/bot-mcp.ts")) {
            const index = name === "tellBot" ? 2 : 1;
            const argument = node.arguments[index];
            if (argument !== undefined) addChatExpression(argument);
          }
          if (name === "noteInChat") {
            const argument = node.arguments[2];
            if (argument !== undefined) addChatExpression(argument);
          }
          if (name === "push" && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "lines" && source.path === "src/connection/bot-mcp.ts") {
            const argument = node.arguments[0];
            if (argument !== undefined) addChatExpression(argument);
          }
        }
      }
      if (ts.isPropertyAssignment(node) && propertyName(node.name) === "reason") {
        if (source.path === "src/tasks/person-link.ts" || source.path === "src/tasks/chain-run.ts" || enclosingFunctionName(node) === "placementDecision") {
          reasonProperty(node, source.path, new Set());
        }
      }
      if (
        ts.isPropertyAssignment(node) &&
        propertyName(node.name) === "lines" &&
        ts.isArrayLiteralExpression(node.initializer) &&
        source.path === "src/connection/bot-mcp.ts"
      ) {
        for (const element of node.initializer.elements) addChatExpression(element);
      }
    });
    walk(source.file, (node) => {
      if (!ts.isFunctionDeclaration(node) && !ts.isMethodDeclaration(node)) return;
      if (node.name === undefined || !ts.isIdentifier(node.name)) return;
      const name = node.name.text;
      if (name.endsWith("Reason") || REASON_HELPER_EXTRA.has(name)) {
        for (const template of returnTemplates(node, new Set([name]))) addReason(template);
      }
      if (LINE_HELPERS.has(name)) {
        for (const template of returnTemplates(node, new Set([name]))) addChat(template);
      }
    });
  }
  return { reasons: [...reasons], chats: [...chats], problems };
}

describe("the codes and data of task waiting reasons", () => {
  test("every waiting reason the server makes has a code with its data and its English text", () => {
    expect(taskReasonLine("waiting for acceptance")).toEqual({ code: "waiting-for-acceptance", text: "waiting for acceptance" });
    expect(taskReasonLine("waiting for confirmation")).toEqual({ code: "waiting-for-confirmation", text: "waiting for confirmation" });
    expect(taskReasonLine("paused")).toEqual({ code: "paused", text: "paused" });
    expect(taskReasonLine("waiting for tasks: t1, t2")).toEqual({
      code: "waiting-for-tasks",
      text: "waiting for tasks: t1, t2",
      tasks: ["t1", "t2"],
    });
    expect(taskReasonLine("starts at 9000")).toEqual({ code: "starts-at", text: "starts at 9000", at: 9000 });
    expect(taskReasonLine("next at 1500")).toEqual({ code: "next-at", text: "next at 1500", at: 1500 });
    expect(taskReasonLine("skipped 2 times, next at 4500")).toEqual({
      code: "skipped-times-next-at",
      text: "skipped 2 times, next at 4500",
      times: 2,
      at: 4500,
    });
    expect(taskReasonLine("waiting to merge")).toEqual({ code: "waiting-to-merge", text: "waiting to merge" });
    expect(taskReasonLine('waiting for a place in queue "q"')).toEqual({
      code: "waiting-for-place",
      text: 'waiting for a place in queue "q"',
      queue: "q",
    });
    expect(taskReasonLine('queue "q" is full')).toEqual({ code: "queue-full", text: 'queue "q" is full', queue: "q" });
    expect(taskReasonLine('queue "q" has no agents')).toEqual({ code: "queue-has-no-agents", text: 'queue "q" has no agents', queue: "q" });
    expect(taskReasonLine('queue "q" has no settings')).toEqual({ code: "queue-has-no-settings", text: 'queue "q" has no settings', queue: "q" });
    expect(taskReasonLine('queue "q" is not in the project settings')).toEqual({
      code: "queue-not-in-settings",
      text: 'queue "q" is not in the project settings',
      queue: "q",
    });
    expect(taskReasonLine('queue "q" names worker node "linux", which the home does not know')).toEqual({
      code: "queue-names-unknown-node",
      text: 'queue "q" names worker node "linux", which the home does not know',
      queue: "q",
      node: "linux",
    });
    expect(taskReasonLine('waiting for an agent in queue "q": waiting for claude: 1 of 1 session in use (running: a)')).toEqual({
      code: "waiting-for-agent",
      text: 'waiting for an agent in queue "q": waiting for claude: 1 of 1 session in use (running: a)',
      queue: "q",
      agent: "claude",
      used: 1,
      limit: 1,
      holders: ["a"],
    });
    expect(taskReasonLine('no agent in queue "q" allows model "m"; allowed models: a, b')).toEqual({
      code: "no-agent-for-model",
      text: 'no agent in queue "q" allows model "m"; allowed models: a, b',
      queue: "q",
      model: "m",
      models: ["a", "b"],
    });
    expect(taskReasonLine("after task a, b was closed")).toEqual({
      code: "after-task-closed",
      text: "after task a, b was closed",
      tasks: ["a", "b"],
    });
    expect(taskReasonLine('project "alpha" is not served')).toEqual({
      code: "project-not-served",
      text: 'project "alpha" is not served',
      id: "alpha",
    });
    expect(taskReasonLine("prepare failed: bad")).toEqual({ code: "prepare-failed", text: "prepare failed: bad", detail: "bad" });
    expect(taskReasonLine("check failed 3 times: the command exited 1")).toEqual({
      code: "check-failed",
      text: "check failed 3 times: the command exited 1",
      times: 3,
      detail: "the command exited 1",
    });
    expect(taskReasonLine("review is clean")).toEqual({ code: "review-is-clean", text: "review is clean" });
    expect(taskReasonLine("review gave no findings")).toEqual({ code: "review-gave-no-findings", text: "review gave no findings" });
    expect(taskReasonLine("review found major problems 2 times")).toEqual({
      code: "review-found-major-problems",
      text: "review found major problems 2 times",
      times: 2,
    });
    expect(taskReasonLine("changes files only the person accepts: one.txt, two.txt")).toEqual({
      code: "changes-files-only-person-accepts",
      text: "changes files only the person accepts: one.txt, two.txt",
      files: ["one.txt", "two.txt"],
    });
    expect(taskReasonLine("could not accept after review: after task a was closed")).toEqual({
      code: "could-not-accept-after-review",
      text: "could not accept after review: after task a was closed",
      detail: "after task a was closed",
    });
    expect(taskReasonLine("step failed: boom")).toEqual({ code: "step-failed", text: "step failed: boom", detail: "boom" });
    expect(taskReasonLine("waiting for review: boom")).toEqual({ code: "review-waits", text: "waiting for review: boom", detail: "boom" });
    expect(taskReasonLine("review could not be opened")).toEqual({ code: "review-could-not-be-opened", text: "review could not be opened" });
    expect(taskReasonLine("review failed: boom")).toEqual({ code: "review-failed", text: "review failed: boom", detail: "boom" });
    expect(taskReasonLine("the review was closed")).toEqual({ code: "review-was-closed", text: "the review was closed" });
    expect(taskReasonLine("the review stopped")).toEqual({ code: "review-stopped", text: "the review stopped" });
    expect(taskReasonLine("checks run again")).toEqual({ code: "checks-run-again", text: "checks run again" });
    expect(taskReasonLine("checks changed, run again")).toEqual({ code: "checks-changed-run-again", text: "checks changed, run again" });
    expect(taskReasonLine("checks failed")).toEqual({ code: "checks-failed", text: "checks failed" });
    expect(taskReasonLine("the checks failed")).toEqual({ code: "checks-failed", text: "the checks failed" });
    expect(taskReasonLine('worker node "linux" does not answer')).toEqual({
      code: "worker-node-does-not-answer",
      text: 'worker node "linux" does not answer',
      node: "linux",
    });
    expect(taskReasonLine('worker node "linux" could not take the content')).toEqual({
      code: "worker-node-could-not-take",
      text: 'worker node "linux" could not take the content',
      node: "linux",
    });
    expect(taskReasonLine("merge failed: conflict")).toEqual({ code: "merge-failed", text: "merge failed: conflict", detail: "conflict" });
    expect(taskReasonLine("code failed: stopped")).toEqual({ code: "link-failed", text: "code failed: stopped", kind: "code", detail: "stopped" });
    expect(taskReasonLine("code was closed")).toEqual({ code: "link-closed", text: "code was closed", kind: "code" });
    expect(taskReasonLine("code changed files")).toEqual({ code: "link-changed-files", text: "code changed files", kind: "code" });
    expect(taskReasonLine("package changed files: a.txt, b.txt")).toEqual({
      code: "link-changed-files",
      text: "package changed files: a.txt, b.txt",
      kind: "package",
      files: ["a.txt", "b.txt"],
    });
    expect(taskReasonLine("the plan was closed")).toEqual({ code: "link-closed", text: "the plan was closed", kind: "plan" });
    expect(taskReasonLine("code could not be opened")).toEqual({ code: "link-could-not-be-opened", text: "code could not be opened", kind: "code" });
    expect(taskReasonLine("the agent stopped (failed): detail")).toEqual({
      code: "agent-stopped",
      text: "the agent stopped (failed): detail",
      detail: "failed: detail",
    });
    expect(taskReasonLine("the agent stopped (timeout): the command (x) exited 1")).toEqual({
      code: "agent-stopped",
      text: "the agent stopped (timeout): the command (x) exited 1",
      detail: "timeout: the command (x) exited 1",
    });
    expect(taskReasonLine("the agent stopped (failed (one)): detail (two)")).toEqual({
      code: "agent-stopped",
      text: "the agent stopped (failed (one)): detail (two)",
      detail: "failed (one): detail (two)",
    });
  });

  test("an unknown reason keeps its English as a text line", () => {
    expect(taskReasonLine("something new")).toEqual({ code: "text", text: "something new" });
  });

  test("every reason template the server writes in its source has a code other than text", () => {
    const { reasons, problems } = sourceLineTemplates();
    expect(problems).toEqual([]);
    expect(reasons.length).toBeGreaterThan(0);
    for (const reason of reasons) expect(taskReasonLine(reason).code, reason).not.toBe("text");
  });
});

describe("the codes and data of the server's lines in chats", () => {
  test("every server line has a code with its data and the same English text", () => {
    expect(noteLine("Accepted after review r1.")).toEqual({
      code: "accepted-after-review",
      text: "Accepted after review r1.",
      id: "r1",
    });
    expect(noteLine("Applied: memory file topics/tea.md.")).toEqual({
      code: "proposal-applied",
      text: "Applied: memory file topics/tea.md.",
      detail: "memory file topics/tea.md",
    });
    expect(noteLine("Not applied: memory file topics/tea.md.")).toEqual({
      code: "proposal-declined",
      text: "Not applied: memory file topics/tea.md.",
      detail: "memory file topics/tea.md",
    });
    expect(noteLine("Not applied: the server started again before an answer.")).toEqual({
      code: "proposal-expired",
      text: "Not applied: the server started again before an answer.",
    });
    expect(noteLine("Not applied: memory file topics/tea.md changed after it was proposed.")).toEqual({
      code: "proposal-out-of-date",
      text: "Not applied: memory file topics/tea.md changed after it was proposed.",
      detail: "memory file topics/tea.md",
    });
    expect(noteLine("Added: project tkrs (/tmp/tkrs). .operad/project.json is a new file in that repository and nothing is committed there.")).toEqual({
      code: "project-added-new",
      text: "Added: project tkrs (/tmp/tkrs). .operad/project.json is a new file in that repository and nothing is committed there.",
      id: "tkrs",
      path: "/tmp/tkrs",
    });
    expect(noteLine("Added: project tkrs (/tmp/tkrs). Its own .operad/project.json was kept as it was.")).toEqual({
      code: "project-added-kept",
      text: "Added: project tkrs (/tmp/tkrs). Its own .operad/project.json was kept as it was.",
      id: "tkrs",
      path: "/tmp/tkrs",
    });
    expect(noteLine("Removed: project tkrs. The folder /tmp/tkrs stays.")).toEqual({
      code: "project-removed",
      text: "Removed: project tkrs. The folder /tmp/tkrs stays.",
      id: "tkrs",
      path: "/tmp/tkrs",
    });
    expect(noteLine("Not added: /tmp/tkrs.")).toEqual({ code: "project-not-added", text: "Not added: /tmp/tkrs.", path: "/tmp/tkrs" });
    expect(noteLine("Not removed: tkrs.")).toEqual({ code: "project-not-removed", text: "Not removed: tkrs.", id: "tkrs" });
    expect(noteLine("Not done: the server started again before an answer.")).toEqual({
      code: "project-not-done",
      text: "Not done: the server started again before an answer.",
    });
    expect(noteLine("Not added: /tmp/tkrs changed. Ask again if the person still wants it.")).toEqual({
      code: "project-not-added-changed",
      text: "Not added: /tmp/tkrs changed. Ask again if the person still wants it.",
      detail: "/tmp/tkrs changed",
    });
    expect(noteLine("Not removed: tkrs changed. Ask again if the person still wants it.")).toEqual({
      code: "project-not-removed-changed",
      text: "Not removed: tkrs changed. Ask again if the person still wants it.",
      detail: "tkrs changed",
    });
    expect(noteLine("Not added: /tmp/tkrs. The person wrote: \"later\"")).toEqual({
      code: "project-not-added",
      text: "Not added: /tmp/tkrs. The person wrote: \"later\"",
      path: "/tmp/tkrs",
      personWrote: "\"later\"",
    });
    expect(noteLine("Added: tool server \"files\".")).toEqual({ code: "tool-server-added", text: "Added: tool server \"files\".", toolServer: "files" });
    expect(noteLine("Not added: tool server \"files\".")).toEqual({ code: "tool-server-not-added", text: "Not added: tool server \"files\".", toolServer: "files" });
    expect(noteLine("Not added: tool server \"files\": boom")).toEqual({
      code: "tool-server-not-added-reason",
      text: "Not added: tool server \"files\": boom",
      toolServer: "files",
      reason: "boom",
    });
    expect(noteLine("Not added: tool server \"files\": the server is gone")).toEqual({
      code: "tool-server-not-added-reason",
      text: "Not added: tool server \"files\": the server is gone",
      toolServer: "files",
      reason: "the server is gone",
    });
    expect(noteLine("Not added: the server started again before an answer.")).toEqual({
      code: "tool-server-not-added-restarted",
      text: "Not added: the server started again before an answer.",
    });
    expect(noteLine("Accepted by the person, relayed by lead.")).toEqual({
      code: "accepted-by-relayed",
      text: "Accepted by the person, relayed by lead.",
      session: "lead",
    });
    expect(noteLine("Merged into main.")).toEqual({ code: "merged-into", text: "Merged into main.", branch: "main" });
    expect(noteLine("Merged into main without passing its checks.")).toEqual({
      code: "merged-unchecked",
      text: "Merged into main without passing its checks.",
      branch: "main",
    });
    expect(noteLine("The work tree was kept because it has uncommitted changes.")).toEqual({
      code: "work-tree-kept",
      text: "The work tree was kept because it has uncommitted changes.",
    });
    expect(noteLine("nothing to do")).toEqual({ code: "nothing-to-do", text: "nothing to do" });
    expect(noteLine("Review started: reading the recent chats.")).toEqual({
      code: "bot-review-started",
      text: "Review started: reading the recent chats.",
    });
    expect(noteLine("Review ended: 2 proposals.")).toEqual({
      code: "bot-review-ended",
      text: "Review ended: 2 proposals.",
      proposals: 2,
      expired: 0,
    });
    expect(noteLine("Review ended: 1 proposal; 1 expired line removed.")).toEqual({
      code: "bot-review-ended",
      text: "Review ended: 1 proposal; 1 expired line removed.",
      proposals: 1,
      expired: 1,
    });
    expect(noteLine("Review ended: nothing to propose.")).toEqual({
      code: "bot-review-ended",
      text: "Review ended: nothing to propose.",
      proposals: 0,
      expired: 0,
    });
    expect(noteLine("Review failed: boom.")).toEqual({
      code: "bot-review-failed",
      text: "Review failed: boom.",
      detail: "boom",
    });
    expect(noteLine("Changed without a proposal: ada/memory/index.md.")).toEqual({
      code: "changed-without-proposal",
      text: "Changed without a proposal: ada/memory/index.md.",
      paths: ["ada/memory/index.md"],
    });
    expect(noteLine("Changed without a proposal: ada/memory/index.md (task t7).")).toEqual({
      code: "changed-without-proposal",
      text: "Changed without a proposal: ada/memory/index.md (task t7).",
      paths: ["ada/memory/index.md"],
      detail: "t7",
    });
    expect(noteLine("Tool servers of other makers are off: they could not be looked at.")).toEqual({
      code: "tool-servers-off",
      text: "Tool servers of other makers are off: they could not be looked at.",
      reason: "they could not be looked at",
    });
    expect(noteLine('Tool server "files" is off: it could not be started.')).toEqual({
      code: "tool-server-off",
      text: 'Tool server "files" is off: it could not be started.',
      toolServer: "files",
      reason: "it could not be started",
    });
    expect(noteLine("Changed .operad/project.json.")).toEqual({
      code: "settings-changed",
      text: "Changed .operad/project.json.",
      detail: ".operad/project.json",
      restarted: false,
    });
    expect(noteLine("Did not change .operad/project.json. The server had started again.")).toEqual({
      code: "settings-declined",
      text: "Did not change .operad/project.json. The server had started again.",
      detail: ".operad/project.json",
      restarted: true,
    });
    expect(noteLine("Did not change .operad/project.json: the file changed after the proposal.")).toEqual({
      code: "settings-out-of-date",
      text: "Did not change .operad/project.json: the file changed after the proposal.",
      detail: ".operad/project.json",
      restarted: false,
    });
    expect(noteLine("a line of the server")).toEqual({ code: "text", text: "a line of the server" });
  });

  test("every chat-line template the server writes in its source has a code other than text", () => {
    const { chats, problems } = sourceLineTemplates();
    expect(problems).toEqual([]);
    expect(chats.length).toBeGreaterThan(0);
    for (const text of chats) expect(noteLine(text).code, text).not.toBe("text");
  });
});

describe("the HTTP interface carries the lines beside the English", () => {
  test("a task's reason has reasonLine and keeps reason, and a chat note has line and keeps text", async () => {
    const f = await httpFixture();
    const opened = await f.api.openTask("alpha", { title: "quiet", text: "do quiet" });
    toAcceptance(f, opened.id);
    const detail = await f.api.readTask(opened.id);
    expect(detail.reason).toBe("waiting for acceptance");
    expect(detail.reasonLine).toEqual({ code: "waiting-for-acceptance", text: "waiting for acceptance" });

    f.chats.note("project-alpha", "Accepted after review r1.");
    const chat = await f.api.readChat("project-alpha");
    const note = chat.messages.find((message) => message.from === "note");
    expect(note?.text).toBe("Accepted after review r1.");
    expect(note?.line).toEqual({ code: "accepted-after-review", text: "Accepted after review r1.", id: "r1" });
    await f.stop();
  });
});
