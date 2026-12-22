// The kinds of raised things (owner, 2026-12-20): a control (`lift` shadow), a card (`card`), the message field and
// the question card (`soft`), and a menu, popover or dialog (`menu` ground with `pop`). A popup's own surface is not
// a view a test can ask for, so each popup's class and style are read where they are written, on both apps.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const REPO = join(import.meta.dir, "..", "..", "..");
const text = (path: string): string => readFileSync(join(REPO, path), "utf8");

describe("the menu kind: the menu ground with the pop shadow", () => {
  for (const [what, file, popup] of [
    ["the desktop's More menu", "desktop/app/pages.tsx", 'popupClass="w-[176px] rounded-(--radius-16) bg-menu'],
    ["the desktop's Model menu of a bot's settings", "desktop/app/botform.tsx", 'popupClass="rounded-(--radius-14) bg-menu'],
    ["the desktop's menus of the settings page", "desktop/app/settings.tsx", 'popupClass="rounded-(--radius-14) bg-menu'],
    ["the desktop's New terminal popover", "desktop/app/terminal.tsx", 'popupClass="w-72 rounded-(--radius-16) bg-menu'],
    ["the desktop's tray panel", "desktop/app/panel.tsx", 'class="rounded-(--radius-16) bg-menu p-1.5"'],
    ["the phone's menu of the three dots", "ios/app/task.tsx", 'popupClass="w-[220px] rounded-(--radius-16) bg-menu'],
  ] as const) {
    test(`${what} has bg-menu and pop`, () => {
      const source = text(file);
      expect(source).toContain(popup);
      // The desktop's popups take their styles (the pop shadow among them) from popupMotion (desktop/app/motion.ts).
      expect(source.includes('boxShadow: shadow("pop")') || source.includes("popupMotion(")).toBe(true);
      expect(source).not.toMatch(/popupClass="[^"]*bg-(lift|sheet)/);
    });
  }
});

describe("the card kind", () => {
  for (const [what, file, line] of [
    ["the desktop's card of facts", "desktop/app/pages.tsx", '<View testID="task-card" style={{ boxShadow: shadow("card") }}'],
    ["the desktop's cards of a bot's page", "desktop/app/botform.tsx", 'style={{ boxShadow: shadow("card") }} class={`${CARD}'],
    ["the desktop's cards of Settings", "desktop/app/settings.tsx", 'style={{ boxShadow: shadow("card") }} class="rounded-(--radius-16) bg-lift'],
    ["the desktop's opened row of a scheduled task", "desktop/app/scheduled.tsx", 'expanded() ? { boxShadow: shadow("card") } : undefined'],
    ["the phone's card of facts", "ios/app/taskcard.tsx", 'style={{ boxShadow: shadow("card") }} class="rounded-(--radius-20) bg-lift'],
  ] as const) {
    test(`${what} has the card shadow`, () => expect(text(file)).toContain(line));
  }
});

// The colour of a drawn run mark is not something a view test can ask for, so the call is read where it is written.
test("a run's mark in the scheduled runs has the colour of its outcome", () =>
  expect(text("desktop/app/scheduled.tsx")).toContain("<StateMark icon={{ name: runIcon(run), color: runMark(run) }} />"));

describe("the soft kind: the message field and the question card", () => {
  test("the phone's field and question card have it", () => {
    expect(text("ios/app/foot.tsx")).toContain('testID={`question-card:${id}`} style={{ boxShadow: shadow("soft") }}');
    expect(text("ios/app/foot.tsx")).toContain('style={{ boxShadow: shadow("soft") }}\n      class="h-[52px]');
    expect(text("ios/app/botfield.tsx")).toContain('style={{ boxShadow: shadow("soft") }}');
  });
});
