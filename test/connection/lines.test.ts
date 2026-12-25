import { triggerMessage } from "../../src/tasks/trigger-events.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import * as ts from "typescript";
import { noteLine, taskReasonLine } from "../../src/connection/lines.ts";
import { checkFailureText, conflictText } from "../../src/projects/merge.ts";
import { conflictMessage } from "../../src/projects/worktree.ts";
import { localZone } from "../../src/tasks/schedule.ts";
import { cleanupTempRoots } from "../support.ts";
import { follow, httpFixture, toAcceptance } from "./http-support.ts";

afterAll(cleanupTempRoots);

interface Source {
  readonly path: string;
  readonly file: ts.SourceFile;
}

const SOURCE_DIRS = ["src/tasks", "src/projects", "src/connection", "src/bots", "src/chats"] as const;
const EXCLUDED_SOURCES = new Set(["src/connection/lines.ts"]);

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

interface ImportBinding {
  readonly path: string;
  readonly imported: string;
}

function sourcePath(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  return relative(process.cwd(), resolve(dirname(from), specifier)).replaceAll("\\", "/");
}

function importsOf(source: Source): ReadonlyMap<string, ImportBinding> {
  const found = new Map<string, ImportBinding>();
  for (const statement of source.file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const path = sourcePath(source.path, statement.moduleSpecifier.text);
    if (path === undefined) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const imported = element.propertyName?.text ?? element.name.text;
      found.set(element.name.text, { path, imported });
    }
  }
  return found;
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function isFunctionLikeNode(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

function walkOwnBody(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => {
    if (isFunctionLikeNode(child)) return;
    walkOwnBody(child, visit);
  });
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
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isAwaitExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function enclosingFunction(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current !== undefined) {
    if (isFunctionLikeNode(current)) return current;
    current = current.parent;
  }
  return undefined;
}

function functionName(node: ts.FunctionLikeDeclaration): string | undefined {
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name !== undefined && ts.isIdentifier(node.name)) {
    return node.name.text;
  }
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  return undefined;
}

function parameterIndex(fn: ts.FunctionLikeDeclaration, name: string): number {
  return fn.parameters.findIndex((parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === name);
}

function isParameter(node: ts.Identifier): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current !== undefined) {
    if (isFunctionLikeNode(current)) {
      if (current.parameters.some((parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === node.text)) {
        return true;
      }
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
  let scope: ts.Node | undefined = node.parent;
  while (scope !== undefined) {
    if (isFunctionLikeNode(scope)) {
      let found: ts.Expression | undefined;
      walkOwnBody(scope.body ?? scope, (item) => {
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
    scope = scope.parent;
  }
  return topLevelVariable(source, node.text);
}

interface NamedFunction {
  readonly name: string;
  readonly fn: ts.FunctionLikeDeclaration;
  readonly source: Source;
}

let cachedFunctions: readonly NamedFunction[] | undefined;

function namedFunctions(): readonly NamedFunction[] {
  if (cachedFunctions !== undefined) return cachedFunctions;
  const found: NamedFunction[] = [];
  for (const source of sources()) {
    walk(source.file, (node) => {
      if (!isFunctionLikeNode(node)) return;
      const name = functionName(node);
      if (name !== undefined) found.push({ name, fn: node, source });
    });
  }
  cachedFunctions = found;
  return found;
}

function functionsCalled(name: string): readonly NamedFunction[] {
  return namedFunctions().filter((entry) => entry.name === name);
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
  "heading": "main",
  "branch": "main",
  "queue": "q",
  "agent": "claude",
  "first": "claude",
  "detail": "the program is missing",
  "list": "a, b",
  "failure": "boom",
  "reason": "boom",
  "fails": "2",
  "majorRounds": "2",
  "skippedCount": "2",
  "skippedTimes.length": "2",
  "next": "1000",
  "now": "1000",
  "name": "linux",
  "review.id": "r1",
  "task.id": "t1",
  "outcome.failed": "boom",
  "outcome.proposed": "2",
  "outcome.expired": "1",
  "path": "/tmp/harbor",
  "task": "t7",
  "also": "",
  "record.path": "/tmp/harbor",
  "record.project": "harbor",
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
  "commit": "abc123",
  "line": "line",
};

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function uniqueSamples(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

const activeSampleHelpers = new Set<string>();

function sampleExpressions(expression: ts.Expression, seen: Set<ts.Node> = new Set()): readonly string[] {
  const node = unwrap(expression);
  if (seen.has(node)) return ["x"];
  const nextSeen = new Set(seen);
  nextSeen.add(node);
  const source = node.getSourceFile();
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    const literals = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
    const options = node.templateSpans.map((span) => {
      const found = sampleExpressions(span.expression, nextSeen);
      return found.length === 0 ? ["x"] : uniqueSamples(found);
    });
    const render = (choices: readonly string[]): string =>
      literals[0] + choices.map((choice, index) => choice + (literals[index + 1] ?? "")).join("");
    const count = options.reduce((total, option) => total * option.length, 1);
    if (count <= 16) {
      let combinations: string[][] = [[]];
      for (const option of options) {
        const next: string[][] = [];
        for (const before of combinations) {
          for (const choice of option) next.push([...before, choice]);
        }
        combinations = next;
      }
      return uniqueSamples(combinations.map(render));
    }
    const base = options.map((option) => option[0] ?? "x");
    const samples = new Set<string>([render(base)]);
    for (const [index, option] of options.entries()) {
      for (const alternative of option.slice(1)) {
        const choices = [...base];
        choices[index] = alternative;
        samples.add(render(choices));
      }
    }
    return [...samples];
  }
  if (ts.isConditionalExpression(node)) {
    return uniqueSamples([
      ...sampleExpressions(node.whenTrue, nextSeen),
      ...sampleExpressions(node.whenFalse, nextSeen),
    ]);
  }
  if (ts.isIdentifier(node)) {
    if (node.text === "undefined") return [];
    const text = node.getText(source).replace(/\s+/g, " ");
    if (Object.prototype.hasOwnProperty.call(SAMPLES, text)) return [SAMPLES[text] ?? ""];
    const initializer = localVariable(node);
    if (initializer !== undefined && initializer !== node) return sampleExpressions(initializer, nextSeen);
    if (isParameter(node)) return ["x"];
    return ["x"];
  }
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
  ) {
    return uniqueSamples([
      ...sampleExpressions(node.left, nextSeen),
      ...sampleExpressions(node.right, nextSeen),
    ]);
  }
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "toLowerCase"
  ) {
    const base = sampleExpressions(node.expression.expression, nextSeen);
    if (base.length > 0) return uniqueSamples(base.map((value) => value.toLowerCase()));
  }
  const text = node.getText(source).replace(/\s+/g, " ");
  if (Object.prototype.hasOwnProperty.call(SAMPLES, text)) return [SAMPLES[text] ?? ""];
  if (text.endsWith(".id")) return ["t1"];
  if (text.endsWith(".state")) return ["pending"];
  if (text.endsWith(".kind")) return ["code"];
  if (text.endsWith(".queue")) return ["q"];
  if (text.endsWith(".owner.id")) return ["alpha"];
  if (text.includes("join(\", \")")) return ["a, b"];
  if (text.includes("toLowerCase()")) return ["added"];
  if (text.startsWith("startDueAt(") || text === "next" || text === "now") return ["1000"];
  if (text.includes("messageOf(") || text.includes("outsideText(")) return ["x"];
  if (ts.isElementAccessExpression(node)) {
    const object = unwrap(node.expression);
    if (ts.isIdentifier(object)) {
      const initializer = localVariable(object);
      if (initializer !== undefined && ts.isObjectLiteralExpression(initializer)) {
        const found: string[] = [];
        for (const property of initializer.properties) {
          if (ts.isPropertyAssignment(property)) found.push(...sampleExpressions(property.initializer, nextSeen));
        }
        if (found.length > 0) return uniqueSamples(found);
      }
    }
  }
  if (ts.isCallExpression(node)) {
    const name = calleeName(node);
    if (name === "oneLine") {
      const arg = node.arguments[0];
      return arg === undefined ? [] : sampleExpressions(arg, nextSeen).map(collapse);
    }
    if (name === "plural") {
      const [countArg, oneArg, manyArg] = node.arguments;
      const counts = countArg === undefined ? ["2"] : sampleExpressions(countArg, nextSeen);
      const ones = oneArg === undefined ? ["x"] : sampleExpressions(oneArg, nextSeen);
      const manies = manyArg === undefined ? ["x"] : sampleExpressions(manyArg, nextSeen);
      const found: string[] = [];
      for (const count of counts.length > 0 ? counts : ["2"]) {
        for (const one of ones.length > 0 ? ones : ["x"]) {
          for (const many of manies.length > 0 ? manies : ["x"]) {
            found.push(`${count} ${one}`, `${count} ${many}`);
          }
        }
      }
      return uniqueSamples(found);
    }
    if (name !== undefined && functionsCalled(name).length > 0) {
      if (activeSampleHelpers.has(name)) return ["x"];
      activeSampleHelpers.add(name);
      try {
        const templates = functionReturnTemplates(name, new Set());
        if (templates.length > 0) return uniqueSamples(templates);
      } finally {
        activeSampleHelpers.delete(name);
      }
    }
  }
  return ["x"];
}

function objectProperty(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const property of object.properties) {
    if (ts.isPropertyAssignment(property) && propertyName(property.name) === name) return property.initializer;
    if (ts.isShorthandPropertyAssignment(property) && property.name.text === name) return property.name;
  }
  return undefined;
}

function hasProperty(object: ts.ObjectLiteralExpression, name: string): boolean {
  return objectProperty(object, name) !== undefined;
}

function stringProperty(object: ts.ObjectLiteralExpression, name: string): string | undefined {
  const value = objectProperty(object, name);
  if (value === undefined) return undefined;
  const node = unwrap(value);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return undefined;
}

function returnExpressions(fn: ts.FunctionLikeDeclaration): readonly ts.Expression[] {
  if (fn.body === undefined) return [];
  const found: ts.Expression[] = [];
  walkOwnBody(fn.body, (node) => {
    if (ts.isReturnStatement(node) && node.expression !== undefined) found.push(node.expression);
  });
  return found;
}

function returnedObjectPropertyTemplates(
  fnName: string,
  property: string,
  seen: Set<string>,
): readonly string[] {
  const key = `${fnName}.${property}`;
  if (seen.has(key)) return [];
  const next = new Set([...seen, key]);
  const templates: string[] = [];
  for (const { fn } of functionsCalled(fnName)) {
    for (const expression of returnExpressions(fn)) {
      const node = unwrap(expression);
      if (ts.isObjectLiteralExpression(node)) {
        const value = objectProperty(node, property);
        if (value === undefined) continue;
        const kind = stringProperty(node, "kind");
        if (kind !== undefined && kind !== "conflict" && kind !== "failed") continue;
        if (kind === undefined && hasProperty(node, "ok")) continue;
        templates.push(...expressionTemplates(value, next));
      } else if (ts.isConditionalExpression(node)) {
        const branchTemplates = [node.whenTrue, node.whenFalse].flatMap((branch) => {
          const branchNode = unwrap(branch);
          if (ts.isObjectLiteralExpression(branchNode)) {
            const value = objectProperty(branchNode, property);
            return value === undefined ? [] : expressionTemplates(value, next);
          }
          return expressionTemplates(branch, next);
        });
        templates.push(...branchTemplates);
      } else if (ts.isCallExpression(node)) {
        const name = calleeName(node);
        if (name !== undefined) templates.push(...returnedObjectPropertyTemplates(name, property, next));
      } else if (ts.isIdentifier(node)) {
        const initializer = localVariable(node);
        if (initializer !== undefined && initializer !== node) {
          const initNode = unwrap(initializer);
          if (ts.isObjectLiteralExpression(initNode)) {
            const value = objectProperty(initNode, property);
            if (value !== undefined) templates.push(...expressionTemplates(value, next));
          } else if (ts.isCallExpression(initNode)) {
            const name = calleeName(initNode);
            if (name !== undefined) templates.push(...returnedObjectPropertyTemplates(name, property, next));
          }
        }
      }
    }
  }
  return templates;
}

function returnTemplates(fn: ts.FunctionLikeDeclaration, seen: Set<string>): readonly string[] {
  return returnExpressions(fn).flatMap((expression) => expressionTemplates(expression, seen));
}

function functionReturnTemplates(name: string, seen: Set<string>): readonly string[] {
  if (seen.has(name)) return [];
  const next = new Set([...seen, name]);
  return functionsCalled(name).flatMap((entry) => returnTemplates(entry.fn, next));
}

function joinedArrayTemplates(
  call: ts.CallExpression,
  seen: Set<string>,
): readonly string[] | undefined {
  if (!ts.isPropertyAccessExpression(call.expression)) return undefined;
  if (call.expression.name.text !== "join") return undefined;
  const array = unwrap(call.expression.expression);
  if (!ts.isArrayLiteralExpression(array)) return undefined;
  const separatorNode = call.arguments[0];
  const separator =
    separatorNode !== undefined && (ts.isStringLiteral(separatorNode) || ts.isNoSubstitutionTemplateLiteral(separatorNode))
      ? separatorNode.text
      : ",";
  let combinations = [""];
  for (const element of array.elements) {
    const options = expressionTemplates(element, seen);
    const choices = options.length === 0 ? ["x"] : options;
    const next: string[] = [];
    for (const before of combinations) {
      for (const choice of choices) next.push(before === "" ? choice : `${before}${separator}${choice}`);
    }
    combinations = next.slice(0, 16);
  }
  return combinations;
}

function expressionTemplates(
  expression: ts.Expression,
  seen: Set<string> = new Set(),
  allowProperty = true,
): readonly string[] {
  const node = unwrap(expression);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
    return sampleExpressions(node);
  }
  if (ts.isConditionalExpression(node)) {
    return [
      ...expressionTemplates(node.whenTrue, seen, allowProperty),
      ...expressionTemplates(node.whenFalse, seen, allowProperty),
    ];
  }
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
  ) {
    return [
      ...expressionTemplates(node.left, seen, allowProperty),
      ...expressionTemplates(node.right, seen, allowProperty),
    ];
  }
  if (ts.isIdentifier(node)) {
    if (node.text === "undefined" || isParameter(node)) return [];
    const initializer = localVariable(node);
    if (initializer === undefined || initializer === node) return [];
    return expressionTemplates(initializer, seen, allowProperty);
  }
  if (ts.isPropertyAccessExpression(node)) {
    if (!allowProperty) return [];
    const root = unwrap(node.expression);
    if (ts.isIdentifier(root)) {
      const initializer = localVariable(root);
      if (initializer !== undefined) {
        const initNode = unwrap(initializer);
        if (ts.isObjectLiteralExpression(initNode)) {
          const value = objectProperty(initNode, node.name.text);
          if (value !== undefined) return expressionTemplates(value, seen, allowProperty);
        }
        if (ts.isCallExpression(initNode)) {
          const name = calleeName(initNode);
          if (name !== undefined) {
            return returnedObjectPropertyTemplates(name, node.name.text, seen);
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
          ts.isPropertyAssignment(property) ? expressionTemplates(property.initializer, seen, allowProperty) : [],
        );
      }
    }
    return [];
  }
  if (ts.isCallExpression(node)) {
    const joined = joinedArrayTemplates(node, seen);
    if (joined !== undefined) return joined;
    const name = calleeName(node);
    if (name === "oneLine") {
      const arg = node.arguments[0];
      return arg === undefined
        ? []
        : expressionTemplates(arg, seen, allowProperty).map(collapse);
    }
    if (name === "requireText") {
      const arg = node.arguments[0];
      return arg === undefined ? [] : expressionTemplates(arg, seen, allowProperty);
    }
    if (name !== undefined) return functionReturnTemplates(name, seen);
    return [];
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
    for (const template of sampleExpressions(node)) add(template);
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
    if (name === "oneLine") {
      const arg = node.arguments[0];
      if (arg !== undefined) {
        for (const template of expressionTemplates(arg, new Set(), true)) add(collapse(template));
      }
      return;
    }
    if (name !== undefined) {
      for (const template of functionReturnTemplates(name, new Set())) add(template);
    }
  }
}

function bodyStoresReason(fn: ts.FunctionLikeDeclaration): boolean {
  if (fn.body === undefined) return false;
  let found = false;
  walkOwnBody(fn.body, (node) => {
    if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      propertyName(node.name) === "reason"
    ) {
      found = true;
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === "reason"
    ) {
      found = true;
    }
  });
  return found;
}

function bodyTransfersReason(fn: ts.FunctionLikeDeclaration, storeNames: ReadonlySet<string>): boolean {
  if (fn.body === undefined) return false;
  const index = parameterIndex(fn, "reason");
  if (index < 0) return false;
  let found = false;
  walkOwnBody(fn.body, (node) => {
    if (found || !ts.isCallExpression(node)) return;
    const name = calleeName(node);
    if (name === undefined || !storeNames.has(name)) return;
    const argument = node.arguments[index];
    if (argument === undefined) return;
    let refers = false;
    walk(argument, (item) => {
      if (ts.isIdentifier(item) && item.text === "reason") refers = true;
    });
    if (refers) found = true;
  });
  return found;
}

interface ParameterPath {
  readonly index: number;
  readonly property?: string | undefined;
}

function parameterReference(expression: ts.Expression, fn: ts.FunctionLikeDeclaration): ParameterPath | undefined {
  const node = unwrap(expression);
  if (ts.isIdentifier(node)) {
    const index = fn.parameters.findIndex((parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === node.text);
    if (index >= 0) return { index };
    const initializer = localVariable(node);
    if (initializer !== undefined && initializer !== node) return parameterReference(initializer, fn);
  }
  if (ts.isPropertyAccessExpression(node)) {
    const base = parameterReference(node.expression, fn);
    if (base !== undefined && base.property === undefined) return { index: base.index, property: node.name.text };
  }
  if (ts.isConditionalExpression(node)) {
    const left = parameterReference(node.whenTrue, fn);
    const right = parameterReference(node.whenFalse, fn);
    return left?.index === right?.index && left?.property === right?.property ? left : left ?? right;
  }
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
  ) {
    const left = parameterReference(node.left, fn);
    const right = parameterReference(node.right, fn);
    return left?.index === right?.index && left?.property === right?.property ? left : left ?? right;
  }
  if (ts.isCallExpression(node)) {
    const name = calleeName(node);
    if (name === "requireText" || name === "oneLine" || name === "String") {
      const arg = node.arguments[0];
      return arg === undefined ? undefined : parameterReference(arg, fn);
    }
  }
  return undefined;
}

function isServerSender(expression: ts.Expression): boolean {
  const node = unwrap(expression);
  if (ts.isObjectLiteralExpression(node)) return stringProperty(node, "type") === "server";
  if (ts.isConditionalExpression(node)) return isServerSender(node.whenTrue) || isServerSender(node.whenFalse);
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  ) {
    return isServerSender(node.left) || isServerSender(node.right);
  }
  if (ts.isIdentifier(node)) {
    const initializer = localVariable(node);
    if (initializer !== undefined && initializer !== node) return isServerSender(initializer);
  }
  return false;
}

interface Writer {
  readonly declaration: ts.FunctionLikeDeclaration;
  readonly sourcePath: string;
  readonly name: string;
  readonly index: number;
  readonly property?: string | undefined;
}

function writerOwnerName(writer: Writer): string | undefined {
  const parent = writer.declaration.parent;
  if (ts.isClassDeclaration(parent) && parent.name !== undefined) return parent.name.text;
  if (ts.isObjectLiteralExpression(parent)) {
    const holder = parent.parent;
    if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) return holder.name.text;
  }
  return undefined;
}

function callMatchesWriter(source: Source, call: ts.CallExpression, writer: Writer): boolean {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) {
    const binding = importsOf(source).get(callee.text);
    if (binding !== undefined) return binding.path === writer.sourcePath && binding.imported === writer.name;
    return source.path === writer.sourcePath && callee.text === writer.name;
  }
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.name) || callee.name.text !== writer.name) {
    return false;
  }
  if (!ts.isMethodDeclaration(writer.declaration)) return false;
  if (source.path === writer.sourcePath) {
    const receiver = unwrap(callee.expression);
    if (receiver.kind === ts.SyntaxKind.ThisKeyword) return true;
    const owner = writerOwnerName(writer);
    return ts.isIdentifier(receiver) && owner !== undefined && receiver.text === owner;
  }
  const declarations = namedFunctions().filter((entry) => entry.name === writer.name);
  return declarations.length === 1 && declarations[0]?.fn === writer.declaration;
}

function sourceLineTemplates(): {
  readonly reasons: readonly string[];
  readonly chats: readonly string[];
  readonly problems: readonly string[];
} {
  const reasons = new Set<string>();
  const chats = new Set<string>();
  const problems: string[] = [];
  const writers = new Map<string, Writer>();
  const addReason = (template: string): void => {
    reasons.add(template);
  };
  const addChat = (template: string): void => {
    chats.add(template);
  };
  const recordWriter = (node: ts.Node, expression: ts.Expression): void => {
    const fn = enclosingFunction(node);
    if (fn === undefined) return;
    const name = functionName(fn);
    if (name === undefined) return;
    const path = parameterReference(expression, fn);
    if (path === undefined) return;
    const key = `${fn.getSourceFile().fileName}:${name}:${path.index}:${path.property ?? ""}`;
    if (!writers.has(key)) {
      writers.set(key, {
        declaration: fn,
        sourcePath: fn.getSourceFile().fileName,
        name,
        index: path.index,
        property: path.property,
      });
    }
  };
  const localArrayPushTemplates = (expression: ts.Expression, allowProperty: boolean): readonly string[] => {
    const fn = enclosingFunction(expression);
    if (fn?.body === undefined) return [];
    const names = new Set<string>();
    walk(expression, (node) => {
      if (!ts.isIdentifier(node)) return;
      const initializer = localVariable(node);
      if (initializer !== undefined && ts.isArrayLiteralExpression(unwrap(initializer))) names.add(node.text);
    });
    if (names.size === 0) return [];
    const found: string[] = [];
    walkOwnBody(fn.body, (node) => {
      if (!ts.isCallExpression(node)) return;
      if (!ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== "push") return;
      const target = node.expression.expression;
      if (!ts.isIdentifier(target) || !names.has(target.text)) return;
      for (const argument of node.arguments) {
        const raw = unwrap(argument);
        if (ts.isTemplateExpression(raw)) {
          const fixed = [raw.head.text, ...raw.templateSpans.map((span) => span.literal.text)].join("");
          if (!/[A-Za-z]{2,}/.test(fixed)) continue;
        }
        for (const template of expressionTemplates(argument, new Set(), allowProperty)) {
          if (/[A-Za-z]{2,}/.test(template)) found.push(template);
        }
      }
    });
    return found;
  };
  const chatArgument = (
    expression: ts.Expression,
    source: Source,
    allowProperty: boolean,
    rememberWriter: boolean,
  ): readonly string[] => {
    const templates = [
      ...expressionTemplates(expression, new Set(), allowProperty),
      ...localArrayPushTemplates(expression, allowProperty),
    ];
    for (const template of templates) chats.add(template);
    if (rememberWriter) recordWriter(expression, expression);
    return templates;
  };
  const addReasonAndChat = (template: string): void => {
    chats.add(template);
    reasons.add(template);
    reasons.add(collapse(template));
  };

  // Functions that store or pass along a task reason.
  const storeNames = new Set<string>();
  for (const entry of namedFunctions()) {
    if (entry.source.path.startsWith("src/tasks/") && bodyStoresReason(entry.fn)) storeNames.add(entry.name);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const entry of namedFunctions()) {
      if (!entry.source.path.startsWith("src/tasks/") || storeNames.has(entry.name)) continue;
      if (bodyTransfersReason(entry.fn, storeNames)) {
        storeNames.add(entry.name);
        changed = true;
      }
    }
  }

  for (const source of sources()) {
    walk(source.file, (node) => {
      if (ts.isCallExpression(node)) {
        const name = calleeName(node);
        if (name === undefined) return;
        const storeEntry = [...namedFunctions()].find(
          (entry) => entry.name === name && entry.source.path.startsWith("src/tasks/") && storeNames.has(name),
        );
        if (storeEntry !== undefined) {
          const reasonIndex = parameterIndex(storeEntry.fn, "reason");
          const argument = reasonIndex >= 0 ? node.arguments[reasonIndex] : undefined;
          if (argument !== undefined) reasonArgument(argument, source.path, addReason, problems, new Set());
        }
        for (const entry of functionsCalled(name)) {
          const reasonIndex = parameterIndex(entry.fn, "reason");
          if (reasonIndex < 0 || !storeNames.has(name)) continue;
          const argument = node.arguments[reasonIndex];
          if (argument !== undefined && entry.source.path.startsWith("src/tasks/")) {
            reasonArgument(argument, source.path, addReason, problems, new Set());
          }
        }
        if (name === "note") {
          const argument = node.arguments[1];
          if (argument !== undefined) chatArgument(argument, source, true, true);
        }
        if (name === "tellBot" && node.arguments[2] !== undefined) {
          chatArgument(node.arguments[2] as ts.Expression, source, true, true);
        }
        if (name === "noteInChat" && node.arguments[2] !== undefined) {
          chatArgument(node.arguments[2] as ts.Expression, source, true, false);
        }
        let hasServerSender = false;
        for (const argument of node.arguments) {
          const object = unwrap(argument);
          if (!ts.isObjectLiteralExpression(object)) continue;
          const sender = objectProperty(object, "sender");
          if (sender !== undefined && isServerSender(sender)) hasServerSender = true;
        }
        if (hasServerSender) {
          const candidates = new Set(["text", "message", "content", "body"]);
          for (const [index, argument] of node.arguments.entries()) {
            const object = unwrap(argument);
            if (ts.isObjectLiteralExpression(object)) {
              if (hasProperty(object, "sender")) continue;
              for (const key of ["text", "message"]) {
                const value = objectProperty(object, key);
                if (value !== undefined) chatArgument(value, source, true, true);
              }
              continue;
            }
            const named = functionsCalled(name).some((entry) => {
              const parameter = entry.fn.parameters[index];
              return parameter !== undefined && ts.isIdentifier(parameter.name) && candidates.has(parameter.name.text);
            });
            if (named) chatArgument(argument, source, true, true);
          }
        }
      }
      if (
        ts.isPropertyAssignment(node) &&
        propertyName(node.name) === "reason" &&
        source.path.startsWith("src/tasks/")
      ) {
        const object = node.parent;
        if (ts.isObjectLiteralExpression(object)) {
          if (hasProperty(object, "passed") || stringProperty(object, "blockedBy") === "state") return;
        }
        reasonArgument(node.initializer, source.path, addReason, problems, new Set());
      }
      if (
        ts.isShorthandPropertyAssignment(node) &&
        node.name.text === "reason" &&
        source.path.startsWith("src/tasks/")
      ) {
        const object = node.parent;
        if (ts.isObjectLiteralExpression(object)) {
          if (hasProperty(object, "passed") || stringProperty(object, "blockedBy") === "state") return;
        }
        reasonArgument(node.name, source.path, addReason, problems, new Set());
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(node.left) &&
        node.left.name.text === "reason" &&
        source.path.startsWith("src/tasks/")
      ) {
        reasonArgument(node.right, source.path, addReason, problems, new Set());
      }
      if (ts.isObjectLiteralExpression(node)) {
        const sender = objectProperty(node, "sender");
        const text = objectProperty(node, "text");
        const message = objectProperty(node, "message");
        if (sender !== undefined && isServerSender(sender)) {
          if (text !== undefined) chatArgument(text, source, true, true);
          if (message !== undefined) chatArgument(message, source, true, true);
        }
        if (hasProperty(node, "note") && text !== undefined) {
          const note = objectProperty(node, "note");
          const noteNode = note === undefined ? undefined : unwrap(note);
          if (noteNode?.kind === ts.SyntaxKind.TrueKeyword) chatArgument(text, source, true, true);
        }
      }
      if (
        ts.isPropertyAssignment(node) &&
        propertyName(node.name) === "messages" &&
        ts.isArrayLiteralExpression(node.initializer)
      ) {
        for (const element of node.initializer.elements) {
          const item = unwrap(element);
          if (!ts.isObjectLiteralExpression(item)) continue;
          const text = objectProperty(item, "text");
          if (text !== undefined) chatArgument(text, source, true, true);
        }
      }
      if (
        ts.isPropertyAssignment(node) &&
        propertyName(node.name) === "kind" &&
        ts.isStringLiteral(node.initializer) &&
        node.initializer.text === "conflict" &&
        ts.isObjectLiteralExpression(node.parent)
      ) {
        const message = objectProperty(node.parent, "message");
        if (message !== undefined) {
          for (const template of expressionTemplates(message, new Set(), true)) addReasonAndChat(template);
        }
      }
      if (
        ts.isPropertyAssignment(node) &&
        propertyName(node.name) === "conflict" &&
        ts.isObjectLiteralExpression(node.parent) &&
        hasProperty(node.parent, "ok")
      ) {
        for (const template of expressionTemplates(node.initializer, new Set(), true)) addReasonAndChat(template);
      }
    });
  }

  // Calls to functions that pass a parameter straight into a stored server message.
  const forwardedMessageSkips = new Map([
    [
      "src/projects/projects.ts:prepareConflicted:ensured.message",
      "the worktree result already read its conflict message where it was made",
    ],
    [
      "src/tasks/tasks.ts:mergeConflicted:result.conflict",
      "the merger result already read its conflict message where it was made",
    ],
    [
      "src/connection/bot-feed.ts:tellBot:notification.content",
      "the feed event's task head is read by noteLine as task-status or task-reports, and a question is the agent's own words",
    ],
    [
      "src/tasks/tasks.ts:chainFailed:posted.text",
      "queueAfterMergeFailure forwards the message it was given; its callers are read",
    ],
  ]);
  const usedSkips = new Set<string>();
  const skipForward = (source: Source, writer: Writer, value: ts.Expression): void => {
    const text = value.getText(source.file).replace(/\s+/g, " ");
    const key = `${source.path}:${writer.name}:${text}`;
    if (!forwardedMessageSkips.has(key)) {
      problems.push(`${source.path}: ${writer.name} forwards a stored message (${text}); name it in the reasoned skip list`);
    }
    usedSkips.add(key);
  };
  const writerList = [...writers.values()];
  for (const writer of writerList) {
    for (const source of sources()) {
      walk(source.file, (node) => {
        if (!ts.isCallExpression(node)) return;
        if (!callMatchesWriter(source, node, writer)) return;
        const argument = node.arguments[writer.index];
        if (argument === undefined) return;
        const raw = unwrap(argument);
        if (writer.property !== undefined) {
          const object = ts.isIdentifier(raw) ? localVariable(raw) : raw;
          const target = object === undefined ? undefined : unwrap(object);
          if (target !== undefined && ts.isObjectLiteralExpression(target)) {
            const value = objectProperty(target, writer.property);
            if (value !== undefined) {
              const unwrapped = unwrap(value);
              if (ts.isPropertyAccessExpression(unwrapped)) skipForward(source, writer, unwrapped);
              else chatArgument(value, source, false, false);
            }
          }
          return;
        }
        if (ts.isPropertyAccessExpression(raw)) skipForward(source, writer, raw);
        else chatArgument(argument, source, false, false);
      });
    }
  }
  for (const key of forwardedMessageSkips.keys()) {
    if (!usedSkips.has(key)) problems.push(`reasoned skip list entry no longer exists: ${key}`);
  }

  // Arrays of server lines returned to chats and written with note().
  for (const entry of namedFunctions()) {
    if (entry.fn.body === undefined) continue;
    const returnsLines = returnExpressions(entry.fn).some((expression) => {
      const node = unwrap(expression);
      return ts.isObjectLiteralExpression(node) && hasProperty(node, "lines");
    });
    if (!returnsLines) continue;
    walkOwnBody(entry.fn.body, (node) => {
      if (
        ts.isPropertyAssignment(node) &&
        propertyName(node.name) === "lines" &&
        ts.isArrayLiteralExpression(node.initializer)
      ) {
        for (const element of node.initializer.elements) {
          for (const template of expressionTemplates(element, new Set(), true)) addChat(template);
        }
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "push" &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "lines"
      ) {
        const argument = node.arguments[0];
        if (argument !== undefined) {
          for (const template of expressionTemplates(argument, new Set(), true)) addChat(template);
        }
      }
    });
  }

  return { reasons: [...reasons], chats: [...chats], problems };
}

describe("the codes and data of task waiting reasons", () => {
  test("every waiting reason the server makes has a code with its data and its English text", () => {
    expect(taskReasonLine("waiting for acceptance")).toEqual({ code: "waiting-for-acceptance", text: "waiting for acceptance" });
    expect(taskReasonLine("waiting for you to accept the task")).toEqual({
      code: "waiting-for-you-to-accept",
      text: "waiting for you to accept the task",
    });
    expect(taskReasonLine("waiting for you to approve the look link")).toEqual({
      code: "waiting-for-approval",
      text: "waiting for you to approve the look link",
      kind: "look",
    });
    expect(taskReasonLine("waiting for you to approve the Code link")).toEqual({
      code: "waiting-for-approval",
      text: "waiting for you to approve the Code link",
      kind: "Code",
    });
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
    for (const [reason, expected] of [
      ["starts at 9000", { code: "starts-at", at: 9000 }],
      ["next at 1500", { code: "next-at", at: 1500 }],
      ["skipped 2 times, next at 4500", { code: "skipped-times-next-at", times: 2, at: 4500 }],
    ] as const) {
      expect(taskReasonLine(reason, "Europe/Paris")).toEqual({ ...expected, text: reason, zone: "Europe/Paris" });
      expect(noteLine(reason, "Europe/Paris")).toEqual({ ...expected, text: reason, zone: "Europe/Paris" });
    }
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
    const unreadable = { code: "review-gave-no-findings", text: "the review's answer could not be read" };
    expect(taskReasonLine("the review's answer could not be read")).toEqual(unreadable);
    expect(taskReasonLine("review gave no findings")).toEqual(unreadable);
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
    expect(taskReasonLine("cancelled")).toEqual({ code: "cancelled", text: "cancelled" });
    expect(taskReasonLine("could not open repeat: start.everyMs must be a positive whole number")).toEqual({
      code: "repeat-could-not-open",
      text: "could not open repeat: start.everyMs must be a positive whole number",
      detail: "start.everyMs must be a positive whole number",
    });
    expect(taskReasonLine("could not open repeat at 1000: disk full")).toEqual({
      code: "repeat-could-not-open",
      text: "could not open repeat at 1000: disk full",
      at: 1000,
      detail: "disk full",
    });
    expect(noteLine("could not open repeat at 1000: disk full", "Europe/Paris")).toEqual({
      code: "repeat-could-not-open",
      text: "could not open repeat at 1000: disk full",
      at: 1000,
      zone: "Europe/Paris",
      detail: "disk full",
    });
    expect(
      taskReasonLine("The task conflicts with the latest main.\n\nMerge the latest main into the task branch, resolve the conflict, and continue."),
    ).toEqual({
      code: "task-conflicts",
      text: "The task conflicts with the latest main.\n\nMerge the latest main into the task branch, resolve the conflict, and continue.",
      branch: "main",
    });
    expect(
      taskReasonLine(
        "The task conflicts with the latest main in these files:\n- a.txt\n- b.txt\n\nMerge the latest main into the task branch, resolve the conflict, and continue.",
      ),
    ).toEqual({
      code: "task-conflicts",
      text: "The task conflicts with the latest main in these files:\n- a.txt\n- b.txt\n\nMerge the latest main into the task branch, resolve the conflict, and continue.",
      branch: "main",
      files: ["a.txt", "b.txt"],
    });
    expect(
      taskReasonLine(
        "The task conflicts with the latest main in these files: - a.txt - b.txt Merge the latest main into the task branch, resolve the conflict, and continue.",
      ),
    ).toEqual({
      code: "task-conflicts",
      text: "The task conflicts with the latest main in these files: - a.txt - b.txt Merge the latest main into the task branch, resolve the conflict, and continue.",
      branch: "main",
      files: ["a.txt", "b.txt"],
    });
    expect(
      taskReasonLine("The check of the merged branch failed: boom\n\nLog: /tmp/log\n\nFix the failure and continue."),
    ).toEqual({
      code: "merge-check-failed",
      text: "The check of the merged branch failed: boom\n\nLog: /tmp/log\n\nFix the failure and continue.",
      reason: "boom",
      detail: "/tmp/log",
    });
    expect(
      taskReasonLine("The check of the merged branch failed: boom Log: /tmp/log Fix the failure and continue."),
    ).toEqual({
      code: "merge-check-failed",
      text: "The check of the merged branch failed: boom Log: /tmp/log Fix the failure and continue.",
      reason: "boom",
      detail: "/tmp/log",
    });
    expect(taskReasonLine("The task worktree has uncommitted changes. Commit them and continue.")).toEqual({
      code: "worktree-uncommitted",
      text: "The task worktree has uncommitted changes. Commit them and continue.",
    });
    expect(taskReasonLine("The task cannot merge until its checks passed on the latest work.")).toEqual({
      code: "cannot-merge-until-checks",
      text: "The task cannot merge until its checks passed on the latest work.",
    });
    expect(taskReasonLine("The approval was for another commit.")).toEqual({
      code: "approval-another-commit",
      text: "The approval was for another commit.",
    });
    expect(taskReasonLine("The task's checks did not pass on the revision to merge; run them again.")).toEqual({
      code: "checks-not-run-again",
      text: "The task's checks did not pass on the revision to merge; run them again.",
    });
    expect(taskReasonLine("The task's checks did not pass on the revision to merge: boom")).toEqual({
      code: "checks-not-passed",
      text: "The task's checks did not pass on the revision to merge: boom",
      detail: "boom",
    });
    expect(taskReasonLine("The task has no commit to merge.")).toEqual({
      code: "no-commit-to-merge",
      text: "The task has no commit to merge.",
    });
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
    expect(taskReasonLine("claude could not be started: its files could not be downloaded")).toEqual({
      code: "claude-download-failed",
      text: "claude could not be started: its files could not be downloaded",
    });
    expect(taskReasonLine("claude could not be started: its files could not be downloaded: offline")).toEqual({
      code: "claude-download-failed",
      text: "claude could not be started: its files could not be downloaded: offline",
      detail: "offline",
    });
    expect(noteLine("claude could not be started: its files could not be downloaded: offline")).toEqual({
      code: "claude-download-failed",
      text: "claude could not be started: its files could not be downloaded: offline",
      detail: "offline",
    });
    expect(taskReasonLine("the agent stopped (failed): detail")).toEqual({
      code: "agent-stopped",
      text: "the agent stopped (failed): detail",
      detail: "failed: detail",
    });
    expect(taskReasonLine("the agent stopped (failed): claude could not be started: its files could not be downloaded: offline")).toEqual({
      code: "agent-stopped",
      text: "the agent stopped (failed): claude could not be started: its files could not be downloaded: offline",
      detail: "failed: claude could not be started: its files could not be downloaded: offline",
      reasonLines: [
        {
          code: "claude-download-failed",
          text: "claude could not be started: its files could not be downloaded: offline",
          detail: "offline",
        },
      ],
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
    expect(noteLine("Your unfinished changes were committed as 0a1b2c3d4e5f.")).toEqual({
      code: "unfinished-committed",
      text: "Your unfinished changes were committed as 0a1b2c3d4e5f.",
      id: "0a1b2c3d4e5f",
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
    expect(noteLine("Added: project harbor (/tmp/harbor). .operad/project.json is a new file in that repository and nothing is committed there.")).toEqual({
      code: "project-added-new",
      text: "Added: project harbor (/tmp/harbor). .operad/project.json is a new file in that repository and nothing is committed there.",
      id: "harbor",
      path: "/tmp/harbor",
    });
    expect(noteLine("Added: project harbor (/tmp/harbor). Its own .operad/project.json was kept as it was.")).toEqual({
      code: "project-added-kept",
      text: "Added: project harbor (/tmp/harbor). Its own .operad/project.json was kept as it was.",
      id: "harbor",
      path: "/tmp/harbor",
    });
    expect(noteLine("Removed: project harbor. The folder /tmp/harbor stays.")).toEqual({
      code: "project-removed",
      text: "Removed: project harbor. The folder /tmp/harbor stays.",
      id: "harbor",
      path: "/tmp/harbor",
    });
    expect(noteLine("Not added: /tmp/harbor.")).toEqual({ code: "project-not-added", text: "Not added: /tmp/harbor.", path: "/tmp/harbor" });
    expect(noteLine("Not removed: harbor.")).toEqual({ code: "project-not-removed", text: "Not removed: harbor.", id: "harbor" });
    expect(noteLine("Not done: the server started again before an answer.")).toEqual({
      code: "project-not-done",
      text: "Not done: the server started again before an answer.",
    });
    expect(noteLine("Not added: /tmp/harbor changed. Ask again if the person still wants it.")).toEqual({
      code: "project-not-added-changed",
      text: "Not added: /tmp/harbor changed. Ask again if the person still wants it.",
      detail: "/tmp/harbor changed",
    });
    expect(noteLine("Not removed: harbor changed. Ask again if the person still wants it.")).toEqual({
      code: "project-not-removed-changed",
      text: "Not removed: harbor changed. Ask again if the person still wants it.",
      detail: "harbor changed",
    });
    expect(noteLine("Not added: /tmp/harbor. The person wrote: \"later\"")).toEqual({
      code: "project-not-added",
      text: "Not added: /tmp/harbor. The person wrote: \"later\"",
      path: "/tmp/harbor",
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
    expect(noteLine("Continue the task.")).toEqual({ code: "continue-task", text: "Continue the task." });
    expect(noteLine("The last round stopped on a network error. Go on from what is in the worktree.")).toEqual({
      code: "network-continue",
      text: "The last round stopped on a network error. Go on from what is in the worktree.",
    });
    expect(noteLine("Work in this folder, and commit your changes before you finish.")).toEqual({
      code: "work-and-commit",
      text: "Work in this folder, and commit your changes before you finish.",
    });
    expect(noteLine("Work in this folder.")).toEqual({ code: "work-here", text: "Work in this folder." });
    expect(noteLine("Read only: change no file. The commit to review is abc123.")).toEqual({
      code: "read-only-review",
      text: "Read only: change no file. The commit to review is abc123.",
      detail: "abc123",
    });
    expect(noteLine("Commit: abc123")).toEqual({ code: "commit-line", text: "Commit: abc123", detail: "abc123" });
    expect(
      noteLine("Please review this task's whole change against its brief and messages (task t1).\n\nrange\n\nbrief"),
    ).toEqual({
      code: "review-prompt",
      text: "Please review this task's whole change against its brief and messages (task t1).\n\nrange\n\nbrief",
      id: "t1",
      detail: "range\n\nbrief",
    });
    const opened = triggerMessage("p", "news", { id: "1", title: "T" }, () => "m1");
    expect(noteLine(opened)).toEqual({ code: "trigger-opened", text: opened, id: "news", detail: "<<<outside m1>>>\nTitle: T\n<<<end of outside m1>>>" });
    expect(noteLine("These are findings from the review of task t1:\nmajor a.ts:1: x Fix: y")).toEqual({
      code: "review-findings",
      text: "These are findings from the review of task t1:\nmajor a.ts:1: x Fix: y",
      id: "t1",
      detail: "major a.ts:1: x Fix: y",
    });
    expect(noteLine("The checks failed: boom. Fix it.\n\nThe end of the log:\nlog")).toEqual({
      code: "checks-failed-prompt",
      text: "The checks failed: boom. Fix it.\n\nThe end of the log:\nlog",
      reason: "boom",
      detail: "log",
    });
    expect(noteLine("The checks failed: boom. Fix it and commit.")).toEqual({
      code: "checks-failed-prompt-commit",
      text: "The checks failed: boom. Fix it and commit.",
      reason: "boom",
    });
    expect(noteLine("code failed: boom. Fix it.")).toEqual({
      code: "task-failed-prompt",
      text: "code failed: boom. Fix it.",
      reason: "code failed: boom",
    });
    expect(noteLine("code failed: boom. Fix it and commit.")).toEqual({
      code: "task-failed-prompt-commit",
      text: "code failed: boom. Fix it and commit.",
      reason: "code failed: boom",
    });
    expect(noteLine("skipped 2 times, next at 1000")).toEqual({
      code: "skipped-times-next-at",
      text: "skipped 2 times, next at 1000",
      times: 2,
      at: 1000,
    });
    expect(noteLine("cancelled")).toEqual({ code: "cancelled", text: "cancelled" });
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

  test("a bot's task feed lines keep their English text and carry the head's code and data", () => {
    expect(noteLine('t1 "one" is pending: waiting for you to accept the task\n\nI changed the parser.')).toEqual({
      code: "task-status",
      text: 't1 "one" is pending: waiting for you to accept the task\n\nI changed the parser.',
      id: "t1",
      title: "one",
      state: "pending",
      reasonLines: [{ code: "waiting-for-you-to-accept", text: "waiting for you to accept the task" }],
      detail: "I changed the parser.",
    });
    expect(noteLine('t1 "one" is pending: waiting for you to accept the task')).toEqual({
      code: "task-status",
      text: 't1 "one" is pending: waiting for you to accept the task',
      id: "t1",
      title: "one",
      state: "pending",
      reasonLines: [{ code: "waiting-for-you-to-accept", text: "waiting for you to accept the task" }],
    });
    expect(noteLine('t1 "one" is pending')).toEqual({
      code: "task-status",
      text: 't1 "one" is pending',
      id: "t1",
      title: "one",
      state: "pending",
    });
    expect(noteLine('t1 "one" is done\n\nFirst block.\n\nSecond block.')).toEqual({
      code: "task-status",
      text: 't1 "one" is done\n\nFirst block.\n\nSecond block.',
      id: "t1",
      title: "one",
      state: "done",
      detail: "First block.\n\nSecond block.",
    });
    expect(noteLine('t1 "one" is done\n\nThe checks failed. Fix it.')).toEqual({
      code: "task-status",
      text: 't1 "one" is done\n\nThe checks failed. Fix it.',
      id: "t1",
      title: "one",
      state: "done",
      detail: "The checks failed. Fix it.",
    });
    expect(noteLine("t1 is closed")).toEqual({ code: "task-status", text: "t1 is closed", id: "t1", state: "closed" });
    expect(noteLine('t1 "one" reports:\n\nstill waiting')).toEqual({
      code: "task-reports",
      text: 't1 "one" reports:\n\nstill waiting',
      id: "t1",
      title: "one",
      detail: "still waiting",
    });
    const conflicts =
      "The task conflicts with the latest main.\n\nMerge the latest main into the task branch, resolve the conflict, and continue.";
    expect(noteLine(`t1 "one" is pending: ${conflicts}\n\nBody`)).toEqual({
      code: "task-status",
      text: `t1 "one" is pending: ${conflicts}\n\nBody`,
      id: "t1",
      title: "one",
      state: "pending",
      reasonLines: [{ code: "task-conflicts", text: conflicts, branch: "main" }],
      detail: "Body",
    });
    expect(noteLine('t1 "one" is pending: something new\n\nBody')).toEqual({
      code: "text",
      text: 't1 "one" is pending: something new\n\nBody',
    });
    expect(noteLine("Which branch?")).toEqual({ code: "text", text: "Which branch?" });
  });

  test("a reason with blank lines of its own is read whole from a task feed line", () => {
    const reasons = [
      checkFailureText("ci failed", "first part\n\nsecond part"),
      conflictText(["a.ts", "b.ts"], "main"),
      conflictMessage(["a.ts", "b.ts"]),
    ];
    for (const reason of reasons) {
      const read = taskReasonLine(reason);
      expect(read.code).not.toBe("text");
      for (const body of [undefined, "I changed the parser.\n\nThen I stopped."]) {
        const text = `t1 "one" is pending: ${reason}${body === undefined ? "" : `\n\n${body}`}`;
        expect(noteLine(text)).toEqual({
          code: "task-status",
          text,
          id: "t1",
          title: "one",
          state: "pending",
          reasonLines: [read],
          ...(body === undefined ? {} : { detail: body }),
        });
      }
    }
  });

  test("a raw detail over two paragraphs keeps all its text", () => {
    const text = 't1 "one" is pending: ci failed: first paragraph\n\nsecond paragraph';
    expect(noteLine(text)).toEqual({
      code: "task-status",
      text,
      id: "t1",
      title: "one",
      state: "pending",
      reasonLines: [{ code: "link-failed", text: "ci failed: first paragraph", kind: "ci", detail: "first paragraph" }],
      detail: "second paragraph",
    });
  });

  test("words of a title are not read as the head's state or report", () => {
    for (const title of ["it is done", "it is pending: x", 'say "no" to it', "who reports:", 'a" b is closed']) {
      const head = { id: "t1", title };
      expect(noteLine(`t1 "${title}" is pending: paused`)).toMatchObject({ ...head, code: "task-status", state: "pending" });
      expect(noteLine(`t1 "${title}" is closed`)).toMatchObject({ ...head, code: "task-status", state: "closed" });
      expect(noteLine(`t1 "${title}" reports:\n\nnews`)).toMatchObject({ ...head, code: "task-reports", detail: "news" });
    }
  });

  test("Review, Reflect and Reflection beginnings keep the same codes", () => {
    for (const verb of ["Review", "Reflect", "Reflection"]) {
      expect(noteLine(`${verb} started: reading the recent chats.`)).toEqual({
        code: "bot-review-started",
        text: `${verb} started: reading the recent chats.`,
      });
      expect(noteLine(`${verb} failed: boom.`)).toEqual({
        code: "bot-review-failed",
        text: `${verb} failed: boom.`,
        detail: "boom",
      });
      expect(noteLine(`${verb} ended: 2 proposals.`)).toEqual({
        code: "bot-review-ended",
        text: `${verb} ended: 2 proposals.`,
        proposals: 2,
        expired: 0,
      });
      expect(noteLine(`${verb} ended: nothing to propose.`)).toEqual({
        code: "bot-review-ended",
        text: `${verb} ended: nothing to propose.`,
        proposals: 0,
        expired: 0,
      });
      expect(noteLine(`${verb} ended: 1 proposal; 1 expired line removed.`)).toEqual({
        code: "bot-review-ended",
        text: `${verb} ended: 1 proposal; 1 expired line removed.`,
        proposals: 1,
        expired: 1,
      });
    }
  });

  test("the lines of Dreaming have their own codes", () => {
    expect(noteLine("Dreaming ended: 1 proposal.")).toEqual({ code: "bot-dreaming-ended", text: "Dreaming ended: 1 proposal.", proposals: 1 });
    expect(noteLine("Dreaming ended: 5 proposals.")).toEqual({ code: "bot-dreaming-ended", text: "Dreaming ended: 5 proposals.", proposals: 5 });
    expect(noteLine("Dreaming failed: boom.")).toEqual({ code: "bot-dreaming-failed", text: "Dreaming failed: boom.", detail: "boom" });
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
    expect(detail.reason).toBe("waiting for you to accept the task");
    expect(detail.reasonLine).toEqual({ code: "waiting-for-you-to-accept", text: "waiting for you to accept the task" });

    f.chats.open({ id: "bot-helper", agent: "fake", folder: f.root });
    f.chats.note("bot-helper", "Accepted after review r1.");
    const chat = await f.api.readChat("bot-helper");
    const note = chat.messages.find((message) => message.from === "note");
    expect(note?.text).toBe("Accepted after review r1.");
    expect(note?.line).toEqual({ code: "accepted-after-review", text: "Accepted after review r1.", id: "r1" });

    f.chats.note(
      "bot-helper",
      't1 "one" is pending: waiting for you to accept the task\n\nI changed the parser.',
    );
    const feed = (await f.api.readChat("bot-helper")).messages.find((message) =>
      message.text.startsWith("t1 \"one\" is pending:"),
    );
    expect(feed?.text).toBe('t1 "one" is pending: waiting for you to accept the task\n\nI changed the parser.');
    expect(feed?.line).toEqual({
      code: "task-status",
      text: 't1 "one" is pending: waiting for you to accept the task\n\nI changed the parser.',
      id: "t1",
      title: "one",
      state: "pending",
      reasonLines: [{ code: "waiting-for-you-to-accept", text: "waiting for you to accept the task" }],
      detail: "I changed the parser.",
    });
    await f.stop();
  });

  test.each([
    { whose: "a project's", owner: "project" },
    { whose: "a bot's own", owner: "bot" },
  ] as const)("the feed line of $whose task in a bot's chat carries its schedule's zone in the read and the stream", async ({ owner }) => {
    const f = await httpFixture();
    const chat = "bot-helper";
    const zone = localZone() === "Europe/Paris" ? "Asia/Shanghai" : "Europe/Paris";
    const start = { days: [1, 2, 3, 4, 5, 6, 7], time: "09:00", zone };
    const id =
      owner === "project"
        ? (await f.api.openTask("alpha", { title: "Zoned", text: "look", start })).id
        : f.alpha.tasks.open(
            {
              id: "own",
              title: "Zoned",
              owner: { type: "bot", id: "helper" },
              opener: { type: "chat", id: chat },
              message: "look",
              rules: { queue: "default", checks: [], doneBy: "accept", start: { kind: "calendar", ...start } },
            },
            { confirmed: true },
          ).id;
    const at = (await f.api.readTask(id)).reasonLine?.at;
    if (typeof at !== "number") throw new Error("no next time");
    const text = `${id} "Zoned" is pending: next at ${at}`;
    f.chats.open({ id: chat, agent: "fake", folder: f.root });
    const stream = await follow(f, chat);
    f.chats.note(chat, text);
    const expected = {
      code: "task-status",
      id,
      title: "Zoned",
      state: "pending",
      reasonLines: [{ code: "next-at", text: `next at ${at}`, at, zone }],
    };
    const read = await f.api.readChat(chat);
    expect(read.messages.find((message) => message.text === text)?.line).toMatchObject(expected);
    const event = await stream.until((item) => item.type === "message" && item.message.text === text);
    if (event.data.type !== "message") throw new Error("not a message");
    expect(event.data.message.line).toMatchObject(expected);
    stream.close();
    await f.stop();
  });
});
