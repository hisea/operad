// The size a room is drawn at follows the screen's pixels per point, which change when the window moves to another
// screen. `nsh test` sets them only as it opens an app, so no view test can change them: this reads the source instead.
// `pixelRatio` is reactive, so a page follows it when its read of it is inside a `computed`.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const APP = join(import.meta.dir, "..", "..", "app");

/** For each call of `pixelRatio` in the source, whether it is in a `computed`, which then follows what it reads. */
function followed(source: string): boolean[] {
  const found: boolean[] = [];
  const visit = (node: ts.Node, inComputed: boolean): void => {
    let inside = inComputed;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === "computed") inside = true;
      if (node.expression.text === "untracked") inside = false;
      if (node.expression.text === "pixelRatio") found.push(inComputed);
    }
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(ts.createSourceFile("page.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), false);
  return found;
}

test.each(["roompage.tsx", "rooms.tsx"])("%s reads the screen's pixels per point only where a change of them is followed", (file) => {
  expect(followed(readFileSync(join(APP, file), "utf8"))).toEqual([true]);
});
