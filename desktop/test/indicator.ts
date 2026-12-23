// A helper of the tests: where nsh's indicator of a tab list stands.
interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

// What is read of a node of the layout tree the app `open` of nsh/test gave.
interface Node {
  readonly testID?: string | null | undefined;
  readonly frame?: Frame | null | undefined;
  readonly children: readonly Node[];
}

// nsh's indicator of a tab list is its first child, a view with no test id: its frame is all a headless run shows of it (its style is the
// app's `pillClass` and `pillStyle`, held by test/logic/motion.test.ts).
export function indicatorOf(app: { layoutTree(): readonly Node[] }, track: string): Frame | undefined {
  const find = (node: Node): Node | undefined => (node.testID === track ? node : node.children.map(find).find((found) => found !== undefined));
  for (const root of app.layoutTree()) {
    const found = find(root);
    if (found === undefined) continue;
    return framed(found.children[0]?.frame);
  }
  return undefined;
}

// A frame as `indicatorOf` gives it: the four numbers.
export function framed(frame: Frame | null | undefined): Frame | undefined {
  return frame === null || frame === undefined ? undefined : { x: frame.x, y: frame.y, width: frame.width, height: frame.height };
}
