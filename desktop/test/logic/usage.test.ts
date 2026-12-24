// What the card of /usage says (src/logic/usage.ts), for both apps: one table of cases.
import { afterEach, describe, expect, test } from "bun:test";
import type { OperadClient, Usage, UsageWindow } from "../../src/api/operad-api";
import { knownUsage, readUsage, usageChangeIn, usageView } from "../../src/logic/usage";
import { setWordsLanguage } from "../../src/logic/words";

afterEach(() => setWordsLanguage("en"));

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const window = (leftPercent: number, extra: Partial<UsageWindow> = {}): UsageWindow => ({ label: "5h", leftPercent, ...extra });
const plan = (id: string, title: string, windows: readonly UsageWindow[], extra: Partial<Usage> = {}): Usage => ({ id, title, windows, stale: false, ...extra });

const claude = (windows: readonly UsageWindow[], extra: Partial<Usage> = {}): Usage => plan("claude", "Claude Max 20x", windows, { plan: "Max 20x", ...extra });
const codex = (windows: readonly UsageWindow[], extra: Partial<Usage> = {}): Usage => plan("codex", "Codex", windows, { plan: "Pro", ...extra });

describe("the tightest window beside the command", () => {
  const stale = { stale: true, error: "codex is not logged in", checkedAt: NOW - 12 * MINUTE };
  const rows: readonly (readonly [string, readonly Usage[], { readonly text: string; readonly state: string } | undefined, string])[] = [
    ["the least left of all plans and windows", [claude([window(60), window(41, { label: "7d", group: "Opus" })]), codex([window(88)])], { text: "Claude 7d, Opus 41% left", state: "plain" }, "Claude 7d, Opus 剩余 41%"],
    ["the first of equals", [claude([window(41)]), codex([window(41)])], { text: "Claude 5h 41% left", state: "plain" }, "Claude 5h 剩余 41%"],
    ["20% is low", [codex([window(20)])], { text: "Codex 5h 20% left", state: "low" }, "Codex 5h 剩余 20%"],
    ["21% is not", [codex([window(21)])], { text: "Codex 5h 21% left", state: "plain" }, "Codex 5h 剩余 21%"],
    ["at the limit", [claude([window(12)]), codex([window(0, { label: "7d" })])], { text: "Codex 7d limit reached", state: "limit" }, "Codex 7d 已到上限"],
    ["the provider's word that it is at the limit", [claude([window(12)]), codex([window(30, { label: "7d", limited: true })])], { text: "Codex 7d limit reached", state: "limit" }, "Codex 7d 已到上限"],
    ["numbers that are not current do not count", [claude([window(60)]), codex([window(2)], stale)], { text: "Claude 5h 60% left", state: "plain" }, "Claude 5h 剩余 60%"],
    ["none current, none beside", [codex([window(2)], stale), plan("grok", "Grok", [], { error: "grok is not logged in" })], undefined, ""],
    ["nothing read", [], undefined, ""],
  ];
  for (const [name, usage, head, zh] of rows) {
    test(name, () => {
      expect(usageView(usage, NOW).head).toEqual(head as never);
      setWordsLanguage("zh-Hans");
      expect(usageView(usage, NOW).head?.text ?? "").toBe(zh);
    });
  }
});

describe("one window's row", () => {
  const reset = NOW + 2 * HOUR + 5 * MINUTE;
  const rows: readonly (readonly [string, UsageWindow, { readonly share: number; readonly shareText: string; readonly state: string }, readonly [string, string]])[] = [
    ["plenty", window(60, { resetsAt: reset }), { share: 60, shareText: "60% left", state: "plain" }, ["5h, 60% left, resets in 2h 5m", "5h，剩余 60%，2 小时 5 分钟后重置"]],
    ["low", window(12, { resetsAt: reset }), { share: 12, shareText: "12% left", state: "low" }, ["5h, 12% left, resets in 2h 5m", "5h，剩余 12%，2 小时 5 分钟后重置"]],
    ["used up", window(0, { resetsAt: reset }), { share: 0, shareText: "Limit reached", state: "limit" }, ["5h, Limit reached, resets in 2h 5m", "5h，已到上限，2 小时 5 分钟后重置"]],
    // The bar of a window the provider calls used up is empty, whatever share it says.
    ["limited", window(30, { limited: true }), { share: 0, shareText: "Limit reached", state: "limit" }, ["5h, Limit reached", "5h，已到上限"]],
    ["no time of reset", window(96), { share: 96, shareText: "96% left", state: "plain" }, ["5h, 96% left", "5h，剩余 96%"]],
    ["a window with a group", window(60, { label: "7d", group: "Opus" }), { share: 60, shareText: "60% left", state: "plain" }, ["7d, Opus, 60% left", "7d, Opus，剩余 60%"]],
  ];
  for (const [name, given, said, [en, zh]] of rows) {
    test(name, () => {
      const row = usageView([codex([given])], NOW).groups[0]?.rows[0];
      expect({ share: row?.share, shareText: row?.shareText, state: row?.state }).toEqual(said as never);
      expect(row?.label).toBe(en);
      setWordsLanguage("zh-Hans");
      expect(usageView([codex([given])], NOW).groups[0]?.rows[0]?.label).toBe(zh);
    });
  }
});

describe("one plan's group", () => {
  const rows: readonly (readonly [string, Usage, { readonly name: string; readonly plan?: string; readonly old: boolean; readonly rows: number }, readonly [string?, string?]])[] = [
    ["the plan is told apart from the name", claude([window(60)]), { name: "Claude", plan: "Max 20x", old: false, rows: 1 }, []],
    ["a title without the plan is the name", codex([window(60)]), { name: "Codex", plan: "Pro", old: false, rows: 1 }, []],
    ["eight windows, none folded", codex(Array.from({ length: 8 }, (_, at) => window(90 - at, { label: `w${at}` }))), { name: "Codex", plan: "Pro", old: false, rows: 8 }, []],
    ["old numbers say when they were read", codex([window(60)], { stale: true, error: "timed out", checkedAt: NOW - 12 * MINUTE }), { name: "Codex", plan: "Pro", old: true, rows: 1 }, ["Not current, read 12m ago", "数据不是最新，12 分钟前读取"]],
    ["without a time, the reason", codex([window(60)], { stale: true, error: "timed out" }), { name: "Codex", plan: "Pro", old: true, rows: 1 }, ["Not current: timed out", "数据不是最新：timed out"]],
    ["unreadable: the reason and no rows", plan("grok", "Grok", [], { stale: true, error: "grok is not logged in" }), { name: "Grok", old: false, rows: 0 }, ["Not current: grok is not logged in", "数据不是最新：grok is not logged in"]],
    ["nothing to say of it", plan("opencode-go", "OpenCode Go", []), { name: "OpenCode Go", old: false, rows: 0 }, ["no numbers yet", "还没有数据"]],
  ];
  for (const [name, row, said, [en, zh]] of rows) {
    test(name, () => {
      const group = usageView([row], NOW).groups[0];
      expect({ name: group?.name, ...(group?.plan === undefined ? {} : { plan: group.plan }), old: group?.old, rows: group?.rows.length }).toEqual(said);
      expect(group?.note).toBe(en);
      setWordsLanguage("zh-Hans");
      expect(usageView([row], NOW).groups[0]?.note).toBe(zh);
    });
  }

  test("the windows keep the server's order", () => {
    const view = usageView([codex([window(10, { label: "b" }), window(90, { label: "a" }), window(50, { label: "c" })])], NOW);
    expect(view.groups[0]?.rows.map((row) => row.name)).toEqual(["b", "a", "c"]);
  });
});

test("the card draws again when a time it shows is written differently, and not for one that no longer runs", () => {
  const usage = [codex([window(60, { resetsAt: NOW + 2 * MINUTE })])];
  const wait = usageChangeIn(usage, NOW) ?? 0;
  const reset = (at: number) => usageView(usage, at).groups[0]?.rows[0]?.reset;
  expect([reset(NOW), reset(NOW + wait - 1), reset(NOW + wait)]).toEqual(["resets in 2m", "resets in 2m", "resets in 1m"]);
  const old = [codex([window(60)], { stale: true, error: "x", checkedAt: NOW - MINUTE })];
  const later = usageChangeIn(old, NOW) ?? 0;
  const note = (at: number) => usageView(old, at).groups[0]?.note;
  expect([note(NOW + later - 1), note(NOW + later)]).toEqual(["Not current, read 1m ago", "Not current, read 2m ago"]);
  expect(usageChangeIn([codex([window(60, { resetsAt: NOW - 1 })])], NOW)).toBeUndefined();
});

test("a read that works is kept for its client; one that fails leaves what was kept", async () => {
  let fails = false;
  const client = { readAgentUsage: () => (fails ? Promise.reject(new Error("away")) : Promise.resolve({ usage: [codex([window(60)])] })) } as unknown as OperadClient;
  expect(knownUsage(client)).toBeUndefined();
  await readUsage(client);
  fails = true;
  await expect(readUsage(client)).rejects.toThrow("away");
  expect(knownUsage(client)?.[0]?.id).toBe("codex");
});

test("a read that ends after one that started later is not kept", async () => {
  const answers: ((usage: readonly Usage[]) => void)[] = [];
  const client = { readAgentUsage: () => new Promise((done) => answers.push((usage) => done({ usage }))) } as unknown as OperadClient;
  const first = readUsage(client);
  const second = readUsage(client);
  answers[1]?.([codex([window(41)])]);
  await second;
  answers[0]?.([codex([window(62)])]);
  await first;
  expect(knownUsage(client)).toEqual([codex([window(41)])]);
});
