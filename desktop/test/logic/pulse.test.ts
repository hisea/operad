// The pulse is nsh's native opacity keyframes, at 1 -> 0.4 -> 1 over 1.6 s,
// and it stops with reduced motion; no timer renders the view.
import { expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const DESKTOP = join(import.meta.dir, "..", "..");
const text = (path: string): string => readFileSync(join(DESKTOP, path), "utf8");

test("pulse.ts uses Animated.keyframes at 1.6 s ease-in-out forever and no timer", () => {
  const source = text("app/pulse.ts");
  expect(source).toContain("Animated.keyframes(");
  expect(source).toContain("keyframes: [1, 0.4, 1]");
  expect(source).toContain("PULSE_MS = 1600");
  expect(source).toContain("easing: \"easeInOut\"");
  expect(source).toContain("iterations: \"infinite\"");
  expect(source).not.toContain("setInterval(");
  expect(source).not.toContain("setTimeout(");
  expect(source).not.toContain("requestAnimationFrame(");
  expect(source).not.toContain("signal(");
});

test("pulse.ts stops the pulse when the system asks for reduced motion", () => {
  expect(text("app/pulse.ts")).toContain("if (!active() || reduceMotion()) return undefined;");
});

test("only the current bar and the working dot take the pulse; finished bars are past", () => {
  const ui = text("app/ui.tsx");
  expect(ui).toContain('const BAR: Readonly<Record<Exclude<Bar, "bad">, string>> = { done: "bg-past", now: "bg-step", todo: "bg-faint" };');
  expect(ui).toContain("const pulsing = (): boolean => barPulses(props.task, { asking: props.asking === true });");
  expect(ui).toContain("const pulse = pulseOpacity(pulsing);");
  expect(ui).toContain('style={bar === "now" ? { opacity: pulse } : undefined}');
  const chat = text("app/chat.tsx");
  expect(chat).toContain("const pulse = pulseOpacity(");
  expect(chat).toContain('style={{ opacity: pulse }} class="mx-px size-1.5 shrink-0 rounded-[3px] bg-step"');
});
