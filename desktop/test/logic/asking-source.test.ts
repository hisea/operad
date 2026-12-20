// Every view that draws Steps passes `asking` from the one taskIsAsking function.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const DESKTOP = join(import.meta.dir, "..", "..");
const text = (path: string): string => readFileSync(join(DESKTOP, path), "utf8");

test("every Steps call names asking, and the pages take it from the inbox with taskIsAsking", () => {
  for (const file of ["app/pages.tsx", "app/chat.tsx"]) {
    const source = text(file);
    const calls = source.match(/<Steps\b[^>]*>/g) ?? [];
    expect(calls.length, file).toBeGreaterThan(0);
    for (const call of calls) expect(call, `${file}: ${call}`).toContain("asking=");
  }
  const pages = text("app/pages.tsx");
  expect(pages).toContain("taskIsAsking(task, { inbox: props.inbox?.() })");
  expect(pages).toContain("taskIsAsking(task, { inbox: { items: items() } })");
  expect(pages).toContain("taskIsAsking(task, { inbox: { items: [props.item()] } })");
  const chat = text("app/chat.tsx");
  expect(chat).toContain("taskIsAsking(task, { chatQuestions:");
  expect(chat).not.toContain("questions.length > 0");
});
