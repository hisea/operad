// A helper of the tests: where nsh's indicator of a tab list stands.
import type { LayoutTreeNode } from "nsh/test";

// nsh's indicator of a tab list is its first child, a view with no test id: its frame is all a headless run shows of it (its style is the
// app's `pillClass` and `pillStyle`, held by test/logic/motion.test.ts).
export function indicatorOf(app: { layoutTree(): LayoutTreeNode[] }, track: string): { x: number; y: number; width: number; height: number } | undefined {
  const find = (node: LayoutTreeNode): LayoutTreeNode | undefined => (node.testID === track ? node : node.children.map(find).find((found) => found !== undefined));
  for (const root of app.layoutTree()) {
    const found = find(root);
    if (found === undefined) continue;
    const frame = found.children[0]?.frame;
    return frame === undefined ? undefined : { x: frame.x, y: frame.y, width: frame.width, height: frame.height };
  }
  return undefined;
}


// A frame as `indicatorOf` gives it: the four numbers.
export function framed(frame: { x: number; y: number; width: number; height: number } | null | undefined): { x: number; y: number; width: number; height: number } | undefined {
  return frame === null || frame === undefined ? undefined : { x: frame.x, y: frame.y, width: frame.width, height: frame.height };
}
