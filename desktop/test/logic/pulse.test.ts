// The pulse is nsh's native opacity keyframes, at 1 -> 0.4 -> 1 over 1.6 s,
// and it stops with reduced motion; no timer renders the view.
import { expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const DESKTOP = join(import.meta.dir, "..", "..");
const text = (path: string): string => readFileSync(join(DESKTOP, path), "utf8");

test("pulse.ts uses Animated.keyframes forever, takes its numbers from the rules of motion, and no timer", () => {
  const source = text("app/pulse.ts");
  expect(source).toContain("Animated.keyframes(");
  expect(source).toContain("keyframes: rule.keyframes");
  expect(source).toContain("duration: rule.ms");
  expect(source).toContain("easing: rule.easing");
  expect(source).toContain("iterations: \"infinite\"");
  // The numbers are in ../src/logic/motion.ts: 1 -> 0.4 -> 1 over 1.6 s, ease in-out.
  expect(source).not.toMatch(/\d{3,}/);
  expect(source).not.toContain("0.4");
  expect(source).not.toContain("setInterval(");
  expect(source).not.toContain("setTimeout(");
  expect(source).not.toContain("requestAnimationFrame(");
  expect(source).not.toContain("signal(");
});

test("pulse.ts stops the pulse when the rules of motion say still (the system asks for reduced motion)", () => {
  expect(text("app/pulse.ts")).toContain("if (!active() || rule === undefined) return undefined;");
  expect(text("app/pulse.ts")).toContain("const rule = rules().pulse;");
});

test("only the current bar and the working dot take the pulse; finished bars are past", () => {
  const ui = text("app/ui.tsx");
  expect(ui).toContain('const BAR: Readonly<Record<Exclude<Bar, "bad">, string>> = { done: "bg-past", now: "bg-step", todo: "bg-faint" };');
  expect(ui).toContain("const pulsing = (): boolean => barPulses(props.task, { asking: props.asking === true });");
  expect(ui).toContain("const pulse = pulseOpacity(pulsing);");
  expect(ui).toContain('style={bar === "now" ? { opacity: pulse } : undefined}');
  const chat = text("app/chat.tsx");
  expect(chat).toContain("const pulse = pulseOpacity(");
  expect(chat).toContain('style={{ opacity: pulse }} class="mx-[calc(var(--u)*2)] size-1.5 shrink-0 rounded-[3px] bg-step"');
});
