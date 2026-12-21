// The spacing and type tables of the desktop design (design/system/README.md,
// "Sizes come from two short tables"), read from tokens.json, and the reader
// that finds every padding, gap, margin and font size in a source file.
//
// It reads class names in string literals (`px-3`, `gap-[13px]`,
// `mt-[calc(var(--u)*12)]`, `text-(length:--fs-ui-13)`), and `padding…`,
// `margin…`, `gap` and `fontSize` in style objects and JSX attributes. A value
// it cannot work out is a finding too: what cannot be read cannot be checked.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";

export interface Tables {
  readonly spacing: readonly number[];
  /** The font sizes of every style but the paper reading ones. */
  readonly font: readonly number[];
  /** The sizes only the paper reading styles have. */
  readonly paper: readonly number[];
  /** The named font sizes (`--size-title` and the like), as the light and dark themes give them. */
  readonly named: Readonly<Record<string, number>>;
}

interface TokensJson {
  readonly spacing: { readonly tokens: readonly { readonly value: string }[] };
  readonly type: {
    readonly groups: readonly {
      readonly name: string;
      readonly styles: readonly { readonly name: string; readonly fontSize: string }[];
    }[];
  };
}

/** The group of tokens.json whose sizes only the paper themes use. */
const PAPER_GROUP = "Reading, paper";

export function readTables(path: string): Tables {
  const json = JSON.parse(readFileSync(path, "utf8")) as TokensJson;
  const sorted = (values: Iterable<number>): number[] => [...new Set(values)].sort((a, b) => a - b);
  const styles = json.type.groups.filter((g) => g.name !== PAPER_GROUP).flatMap((g) => g.styles);
  const font = sorted(styles.map((s) => parseFloat(s.fontSize)));
  const paper = sorted(
    json.type.groups
      .filter((g) => g.name === PAPER_GROUP)
      .flatMap((g) => g.styles.map((s) => parseFloat(s.fontSize)))
      .filter((size) => !font.includes(size)),
  );
  return {
    spacing: sorted([0, ...json.spacing.tokens.map((t) => parseFloat(t.value))]),
    font,
    paper,
    named: Object.fromEntries(styles.map((s) => [s.name, parseFloat(s.fontSize)])),
  };
}

export interface Finding {
  readonly file: string;
  readonly line: number;
  /** The class name, or `property: number` for a style: what an exception names. */
  readonly value: string;
  readonly problem: string;
}

export const message = (f: Finding): string => `${f.file}:${f.line}  ${f.value}  ${f.problem}`;

/** An allowed value: this many uses of `value` in `file`. */
export interface Allowed {
  readonly file: string;
  readonly value: string;
  readonly count: number;
  readonly reason: string;
}

/** What is left after the allowed ones, and the entries that no longer match what the sources hold. */
export function judge(findings: readonly Finding[], allowed: readonly Allowed[]): string[] {
  const key = (file: string, value: string): string => `${file}  ${value}`;
  const found = new Map<string, Finding[]>();
  for (const f of findings) found.set(key(f.file, f.value), [...(found.get(key(f.file, f.value)) ?? []), f]);
  const out: string[] = [];
  const listed = new Set<string>();
  for (const a of allowed) {
    const k = key(a.file, a.value);
    listed.add(k);
    const uses = found.get(k) ?? [];
    if (uses.length > a.count) out.push(...uses.map((f) => `${message(f)} (listed ${a.count} times, found ${uses.length})`));
    if (uses.length < a.count) out.push(`${a.file}  ${a.value}  is listed ${a.count} times and found ${uses.length}: update the list`);
  }
  for (const [k, uses] of found) if (!listed.has(k)) out.push(...uses.map(message));
  return out;
}

const SPACING_CLASS = /^(-?)(?:p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy])-(.+)$/;
const SPACING_PROPERTY = /^(?:(?:padding|margin)(?:Top|Right|Bottom|Left|Horizontal|Vertical|Start|End|Inline|Block)?|gap|rowGap|columnGap)$/;
/** Tailwind's own text sizes, in points. */
const TEXT_STEPS: Readonly<Record<string, number>> = { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, "2xl": 24, "3xl": 30, "4xl": 36 };
const NUMBER = String.raw`(-?\d+(?:\.\d+)?)`;
const BRACKET = new RegExp(String.raw`^\[(?:${NUMBER}(?:px)?|calc\(var\(--u\)\*${NUMBER}\))\]$`);

const nearest = (table: readonly number[], size: number): string => {
  const best = Math.min(...table.map((v) => Math.abs(v - size)));
  return table.filter((v) => Math.abs(v - size) === best).join(" or ");
};

function spacingProblem(tables: Tables, size: number): string | undefined {
  if (tables.spacing.includes(size)) return undefined;
  const near = nearest(tables.spacing, Math.abs(size));
  if (size < 0) return `is a negative margin, allowed only as a listed exception; nearest table value of its length is ${near}`;
  return `is not in the spacing table; nearest is ${near}`;
}

function fontProblem(tables: Tables, size: number): string | undefined {
  if (tables.font.includes(size)) return undefined;
  const near = nearest(tables.font, size);
  if (!Number.isInteger(size)) return `is a half pixel; nearest in the type table is ${near}`;
  if (tables.paper.includes(size)) return `is only for the paper reading styles (use their tokens); nearest in the type table is ${near}`;
  return `is not in the type table; nearest is ${near}`;
}

const UNREADABLE = "cannot be read as a number, so it cannot be checked";

/** The number in `[13px]` or `[calc(var(--u)*13)]`. */
function bracket(text: string): number | undefined {
  const match = BRACKET.exec(text);
  const digits = match?.[1] ?? match?.[2];
  return digits === undefined ? undefined : Number(digits);
}

/** The start of a padding, gap or margin class, for one that a template cuts off before its end. */
const SPACING_START = /^-?(?:p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy])-/;
/** The start of a font size written as a value; `text-` alone may be a color's name, so it is not one. */
const FONT_SIZE_START = /^text-(?:\[(?!#|color)|\(length)/;

/** The problem of one class name, if it is a padding, gap, margin or font size that the tables do not have. `cut`: a template's `${…}` goes on with it. */
function classProblem(tables: Tables, name: string, cut: boolean): string | undefined {
  const bare = name.replace(/^(?:[\w@-]+(?:\[[^\]]*\])?:)*!?/, "").replace(/!$/, "");
  if (cut && (SPACING_START.test(bare) || FONT_SIZE_START.test(bare))) return UNREADABLE;
  const spacing = SPACING_CLASS.exec(bare);
  if (spacing !== null) {
    const sign = spacing[1] === "-" ? -1 : 1;
    const value = spacing[2] ?? "";
    if (value === "auto") return undefined;
    if (value === "px") return spacingProblem(tables, sign);
    if (/^\d+(\.\d+)?$/.test(value)) return spacingProblem(tables, sign * Number(value) * 4);
    const token = /^\(--(?:space|sp)-(\d+)\)$/.exec(value);
    if (token !== null) return spacingProblem(tables, sign * Number(token[1]));
    if (!value.startsWith("[") && !value.startsWith("(")) return undefined;
    const size = bracket(value);
    return size === undefined ? UNREADABLE : spacingProblem(tables, sign * size);
  }
  if (!bare.startsWith("text-")) return undefined;
  const value = bare.slice("text-".length).replace(/\/.*$/, "");
  const step = TEXT_STEPS[value];
  if (step !== undefined) return fontProblem(tables, step);
  const variable = /^[([]length:(?:var\()?--([\w-]+)\)?[)\]]$/.exec(value)?.[1];
  if (variable !== undefined) {
    // The app's own scaled sizes carry their design size in the name (`--fs-ui-13`).
    const size = /^fs-[a-z]+-(\d+)$/.exec(variable)?.[1] ?? tables.named[variable.replace(/^size-/, "")];
    return size === undefined ? UNREADABLE : fontProblem(tables, Number(size));
  }
  const size = bracket(value);
  if (size !== undefined) return fontProblem(tables, size);
  return /^\[(\d|calc|length)/.test(value) ? UNREADABLE : undefined;
}

const parse = (file: string, text: string): ts.SourceFile =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/** The value a name has where it is used: a `const` of an enclosing block or file, or one imported from a relative module. */
function declared(name: string, from: ts.Node): ts.Expression | undefined {
  for (let node: ts.Node | undefined = from; node !== undefined; node = node.parent) {
    if (!ts.isBlock(node) && !ts.isSourceFile(node)) continue;
    for (const statement of node.statements) {
      if (ts.isVariableStatement(statement)) {
        const found = statement.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name);
        if (found !== undefined) return found.initializer;
      }
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
        const bindings = statement.importClause?.namedBindings;
        if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
        const imported = bindings.elements.find((e) => e.name.text === name);
        const target = statement.moduleSpecifier.text;
        if (imported === undefined || !target.startsWith(".")) continue;
        const path = resolve(dirname(from.getSourceFile().fileName), target);
        const file = [`${path}.ts`, `${path}.tsx`, path].find((p) => existsSync(p));
        if (file === undefined) return undefined;
        const source = parse(file, readFileSync(file, "utf8"));
        return declared((imported.propertyName ?? imported.name).text, source);
      }
    }
  }
  return undefined;
}

/** The numbers an expression can be: none for `undefined`, undefined when it cannot be worked out. */
function numbers(node: ts.Expression): number[] | undefined {
  if (ts.isNumericLiteral(node)) return [Number(node.text)];
  if (ts.isStringLiteral(node)) {
    const match = /^(-?\d+(?:\.\d+)?)(?:px)?$/.exec(node.text);
    return match === null ? undefined : [Number(match[1])];
  }
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return numbers(node.expression);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) return numbers(node.operand)?.map((n) => -n);
  if (ts.isConditionalExpression(node)) {
    const a = numbers(node.whenTrue);
    const b = numbers(node.whenFalse);
    return a === undefined || b === undefined ? undefined : [...a, ...b];
  }
  if (ts.isBinaryExpression(node)) {
    const a = numbers(node.left);
    const b = numbers(node.right);
    const kind = node.operatorToken.kind;
    if (a === undefined || b === undefined) return undefined;
    if (kind === ts.SyntaxKind.PlusToken) return a.flatMap((x) => b.map((y) => x + y));
    if (kind === ts.SyntaxKind.MinusToken) return a.flatMap((x) => b.map((y) => x - y));
    return undefined;
  }
  // `scaled(points, percent)` is the design's length at the interface scale.
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "scaled") {
    const points = node.arguments[0];
    return points === undefined ? undefined : numbers(points);
  }
  if (ts.isIdentifier(node)) {
    if (node.text === "undefined") return [];
    const value = declared(node.text, node);
    return value === undefined ? undefined : numbers(value);
  }
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    let object = declared(node.expression.text, node);
    while (object !== undefined && (ts.isAsExpression(object) || ts.isSatisfiesExpression(object))) object = object.expression;
    if (object === undefined || !ts.isObjectLiteralExpression(object)) return undefined;
    const property = object.properties.find((p) => p.name !== undefined && ts.isIdentifier(p.name) && p.name.text === node.name.text);
    return property !== undefined && ts.isPropertyAssignment(property) ? numbers(property.initializer) : undefined;
  }
  return undefined;
}

/** Every value of one source file that the tables do not allow. `file` is the name findings carry; `path` is where it is, for its imports. */
export function findSizes(tables: Tables, file: string, text: string, path: string = file): Finding[] {
  const source = parse(path, text);
  const out: Finding[] = [];
  const add = (at: number, value: string, problem: string): void => {
    out.push({ file, line: source.getLineAndCharacterOfPosition(at).line + 1, value, problem });
  };
  const property = (name: string, node: ts.Node, value: ts.Expression): void => {
    const problemOf = name === "fontSize" ? fontProblem : SPACING_PROPERTY.test(name) ? spacingProblem : undefined;
    if (problemOf === undefined) return;
    const sizes = numbers(value);
    if (sizes === undefined) add(node.getStart(), `${name}: ${value.getText()}`, UNREADABLE);
    else {
      for (const size of sizes) {
        const problem = problemOf(tables, size);
        if (problem !== undefined) add(node.getStart(), `${name}: ${size}`, problem);
      }
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      for (const match of node.text.matchAll(/\S+/g)) {
        const cut = (ts.isTemplateHead(node) || ts.isTemplateMiddle(node)) && match.index + match[0].length === node.text.length;
        const problem = classProblem(tables, match[0], cut);
        // The text starts one character in, after its quote; a multi-line template counts its own lines.
        if (problem !== undefined) add(node.getStart() + 1 + match.index, match[0], problem);
      }
    } else if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) {
      property(node.name.text, node, node.initializer);
    } else if (ts.isShorthandPropertyAssignment(node)) {
      property(node.name.text, node, node.name);
    } else if (ts.isJsxAttribute(node) && node.initializer !== undefined && ts.isJsxExpression(node.initializer)) {
      const value = node.initializer.expression;
      if (value !== undefined) property(node.name.getText(), node, value);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}
