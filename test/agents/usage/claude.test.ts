/**
 * Claude: the experimental Agent SDK usage answer becomes the plan and the
 * plan's windows, any other shape is one `unknown` row with a reason, and a
 * reading closes the session it started so no claude is left behind.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CLAUDE_SDK_PACKAGE,
  ClaudeAskError,
  SOURCES,
  checkoutClaudeSdkEntry,
  claudeSdkEntry,
  createClaudeAsk,
  createClaudeSource,
  parseClaudeUsage,
  type ClaudeSession,
  type Snapshot,
} from "../../../src/agents/index.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../../support.ts";
import { testEnv } from "./support.ts";

const ANSWER = {
  session: { total_cost_usd: 0, model_usage: {} },
  subscription_type: "max",
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 5, resets_at: "2026-12-14T03:29:59.955902+00:00" },
    seven_day: { utilization: 57, resets_at: "2026-12-15T00:59:59.955920+00:00" },
    seven_day_oauth_apps: null,
    seven_day_opus: null,
    seven_day_sonnet: { utilization: 20, resets_at: "2026-12-15T00:59:59.955920+00:00" },
    model_scoped: [{ display_name: "Fable", utilization: 49, resets_at: "2026-12-15T00:59:59.956044+00:00" }],
    extra_usage: { is_enabled: false },
  },
  behaviors: null,
};

afterAll(cleanupTempRoots);

async function fakeClaudeFile(): Promise<string> {
  const root = await tempRoot("operad-usage-claude-");
  const path = join(root, "claude");
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  chmodSync(path, 0o755);
  return path;
}

function fakeSession(
  answer: () => Promise<unknown>,
  counts: { asks: number; closes: number },
): ClaudeSession {
  return {
    askUsage: () => {
      counts.asks += 1;
      return answer();
    },
    close: () => {
      counts.closes += 1;
      return Promise.resolve();
    },
  };
}

describe("the answer becomes the plan and its windows", () => {
  test("the sources read Claude among their subscriptions", () => {
    expect(SOURCES.find((source) => source.id === "claude")?.title).toBe("Claude");
  });

  test.each([
    [ANSWER, "Claude max"],
    [{ subscription_type: "pro", rate_limits_available: false }, "Claude pro"],
    [{ rate_limits_available: false }, "Claude"],
  ])("the Claude title names the plan the answer gives, and nothing more: %#", (answer, title) => {
    const claude = SOURCES.find((source) => source.id === "claude");
    expect(claude?.titleOf?.(parseClaudeUsage(answer))).toBe(title);
  });

  test("the plan and each window, with what is left and when it resets", () => {
    expect(parseClaudeUsage(ANSWER)).toEqual({
      plan: "max",
      windows: [
        { label: "5h", usedPercent: 5, resetsAt: Date.parse("2026-12-14T03:29:59.955902+00:00") },
        { label: "7d", usedPercent: 57, resetsAt: Date.parse("2026-12-15T00:59:59.955920+00:00") },
        {
          label: "7d",
          group: "Sonnet",
          usedPercent: 20,
          resetsAt: Date.parse("2026-12-15T00:59:59.955920+00:00"),
        },
        {
          label: "7d",
          group: "Fable",
          usedPercent: 49,
          resetsAt: Date.parse("2026-12-15T00:59:59.956044+00:00"),
        },
      ],
    });
  });

  test("an Opus weekly window is its own group", () => {
    const snapshot = parseClaudeUsage({
      subscription_type: "max",
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 5 },
        seven_day: { utilization: 57 },
        seven_day_opus: { utilization: 100 },
      },
    });
    expect(snapshot.windows).toEqual([
      { label: "5h", usedPercent: 5 },
      { label: "7d", usedPercent: 57 },
      { label: "7d", group: "Opus", usedPercent: 100 },
    ]);
  });

  test("a model's window is not repeated when its named key gave it too", () => {
    const snapshot = parseClaudeUsage({
      subscription_type: "max",
      rate_limits_available: true,
      rate_limits: {
        seven_day_opus: { utilization: 12 },
        seven_day_sonnet: { utilization: 20 },
        model_scoped: [
          { display_name: "Opus", utilization: 12 },
          { display_name: "opus", utilization: 12 },
          { display_name: "Sonnet", utilization: 20 },
          { display_name: "Fable", utilization: 49 },
        ],
      },
    });
    expect(snapshot.windows).toEqual([
      { label: "7d", group: "Opus", usedPercent: 12 },
      { label: "7d", group: "Sonnet", usedPercent: 20 },
      { label: "7d", group: "Fable", usedPercent: 49 },
    ]);
  });

  test("a null or malformed window is left out, not guessed at", () => {
    const snapshot = parseClaudeUsage({
      subscription_type: "pro",
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: null, resets_at: null },
        seven_day: { utilization: "57" },
        seven_day_opus: { utilization: 12 },
        seven_day_sonnet: null,
        model_scoped: [{ utilization: 3 }, { display_name: "Fable", utilization: 4 }],
      },
    });
    expect(snapshot).toEqual({
      plan: "pro",
      windows: [
        { label: "7d", group: "Opus", usedPercent: 12 },
        { label: "7d", group: "Fable", usedPercent: 4 },
      ],
    });
  });

  test("unused windows are no window; a used-up one has nothing left", () => {
    expect(
      parseClaudeUsage({ subscription_type: "max", rate_limits_available: true, rate_limits: { five_hour: null } }),
    ).toEqual({ plan: "max", windows: [], error: "claude gave no rate limit windows" });
    const usedUp = parseClaudeUsage({
      rate_limits_available: true,
      rate_limits: { five_hour: { utilization: 100 } },
    });
    expect(usedUp.windows).toEqual([{ label: "5h", usedPercent: 100 }]);
  });
});

describe("a shape the usage module does not know is one row with a reason", () => {
  test("rate_limits_available false says plan limits do not apply", () => {
    expect(parseClaudeUsage({ subscription_type: "pro", rate_limits_available: false, rate_limits: null })).toEqual({
      plan: "pro",
      windows: [],
      error: "plan limits do not apply to this Claude Code login",
    });
  });

  test("a missing or changed field is a shape the usage module does not know", () => {
    const shape = "claude gave usage in a shape this plugin does not know";
    expect(parseClaudeUsage(null)).toEqual({ windows: [], error: shape });
    expect(parseClaudeUsage({ subscription_type: "max" })).toEqual({ plan: "max", windows: [], error: shape });
    expect(parseClaudeUsage({ rate_limits_available: true })).toEqual({
      windows: [],
      error: "claude gave no rate limits",
    });
  });

  test.each([
    { fails: new ClaudeAskError("timeout", "slow"), error: "claude did not answer in time" },
    { fails: new Error("boom"), error: "claude's usage answer could not be read" },
    { fails: new ClaudeAskError("start", "missing"), error: "claude could not be started" },
    { fails: new ClaudeAskError("sdk", "missing"), error: "claude's usage reader is not installed" },
    {
      fails: new ClaudeAskError("sdk", "claude could not be started: its files could not be downloaded: offline"),
      error: "claude could not be started: its files could not be downloaded: offline",
    },
  ])("an ask that fails reports its reason and never throws: $error", async ({ fails, error }) => {
    const env = testEnv({ claudeCommand: await fakeClaudeFile() });
    const source = createClaudeSource(() => Promise.reject(fails));
    expect(await source.read(env)).toEqual({ windows: [], error });
  });

  test("an ask that throws at once reports its reason too", async () => {
    const env = testEnv({ claudeCommand: await fakeClaudeFile() });
    const source = createClaudeSource(() => {
      throw new ClaudeAskError("start", "missing");
    });
    expect(await source.read(env)).toEqual({ windows: [], error: "claude could not be started" });
  });

  test("a reading whose answer changed under it is unknown, not a failed tick", async () => {
    const fakeClaude = await fakeClaudeFile();
    const source = createClaudeSource(() => Promise.resolve({ something_else: true }));
    expect(await source.read(testEnv({ claudeCommand: fakeClaude }))).toEqual({
      windows: [],
      error: "claude gave usage in a shape this plugin does not know",
    });
  });

});

describe("the session is started once and closed", () => {
  test("one ask, one close, on a good answer", async () => {
    const fakeClaude = await fakeClaudeFile();
    const counts = { asks: 0, closes: 0 };
    const ask = createClaudeAsk(() => Promise.resolve(fakeSession(() => Promise.resolve(ANSWER), counts)));
    expect(parseClaudeUsage(await ask(fakeClaude, 1_000, undefined))).toMatchObject({ plan: "max" });
    expect(counts).toEqual({ asks: 1, closes: 1 });
  });

  const never = () => new Promise<never>(() => undefined);
  const answers = () => Promise.resolve(ANSWER);

  const account = (subscriptionType: unknown) => ({
    account: { subscriptionType, email: "person@example.invalid", organization: "Example Org" },
  });
  test.each([
    { name: "the plan is named as the first-connect answer names it, without Claude", first: account("Claude Ultra"), plan: "Ultra" },
    { name: "a name with spaces, after Claude in any case, comes as it is", first: account("CLAUDE Max 20x"), plan: "Max 20x" },
    { name: "a name without Claude comes as it is", first: account("Enterprise"), plan: "Enterprise" },
    { name: "Claude alone names no plan", first: account("Claude"), plan: "max" },
    { name: "an empty name is none", first: account(""), plan: "max" },
    { name: "a name that is not a string is none", first: account(5), plan: "max" },
    { name: "a first answer without the account keeps the kind", first: {}, plan: "max" },
  ])("$name", async ({ first, plan }) => {
    const fakeClaude = await fakeClaudeFile();
    const source = createClaudeSource(
      createClaudeAsk(() =>
        Promise.resolve({
          ...fakeSession(() => Promise.resolve(ANSWER), { asks: 0, closes: 0 }),
          started: () => Promise.resolve(first),
        }),
      ),
    );
    const snapshot = await source.read(testEnv({ claudeCommand: fakeClaude }));
    // The whole snapshot: nothing of the account but the plan's name is in it.
    expect(snapshot).toEqual({ ...parseClaudeUsage(ANSWER), plan });
    expect(source.titleOf?.(snapshot)).toBe(`Claude ${plan}`);
  });

  // `waits`: the ask ends only when its time limit fires.
  test.each([
    {
      name: "a session that does not answer is closed and its reading says so",
      session: { askUsage: never },
      waits: true,
      kind: "timeout" as const,
      asks: 1,
    },
    {
      name: "a session whose ask throws is closed too",
      session: { askUsage: () => Promise.reject(new Error("no answer")) },
      waits: false,
      kind: "answer" as const,
      asks: 1,
    },
    {
      name: "a claude that fails to start is a start failure, not an unread answer",
      session: { askUsage: answers, started: () => Promise.reject(new Error("spawn claude ENOENT")) },
      waits: false,
      kind: "start" as const,
      asks: 0,
    },
    {
      name: "a claude that does not start in time is a timeout, and is closed",
      session: { askUsage: answers, started: never },
      waits: true,
      kind: "timeout" as const,
      asks: 0,
    },
  ])("$name", async ({ session, waits, kind, asks }) => {
    const fakeClaude = await fakeClaudeFile();
    const counts = { asks: 0, closes: 0 };
    const clock = manualClock();
    const ask = createClaudeAsk(() =>
      Promise.resolve({
        ...fakeSession(session.askUsage, counts),
        ...("started" in session ? { started: session.started } : {}),
      }),
    );
    const failed = ask(fakeClaude, 5, undefined, clock).catch((failure: unknown) => failure);
    if (waits) {
      await clock.when(() => clock.pending > 0);
      clock.fireTimeouts();
    }
    const error = await failed;
    expect(error).toBeInstanceOf(ClaudeAskError);
    expect((error as ClaudeAskError).kind).toBe(kind);
    expect(counts).toEqual({ asks, closes: 1 });
  });

  test("a command that is not on the machine is not a subscription", async () => {
    const root = await tempRoot("operad-usage-claude-");
    let starts = 0;
    const ask = createClaudeAsk(async () => {
      starts += 1;
      return fakeSession(() => Promise.resolve(ANSWER), { asks: 0, closes: 0 });
    });
    await expect(ask(join(root, "missing"), 1_000, undefined)).rejects.toMatchObject({ kind: "start" });
    expect(starts).toBe(0);
  });

  test("a failed SDK load is an sdk failure and no session starts", async () => {
    const fakeClaude = await fakeClaudeFile();
    let starts = 0;
    const ask = createClaudeAsk(
      async () => {
        starts += 1;
        return fakeSession(() => Promise.resolve(ANSWER), { asks: 0, closes: 0 });
      },
      () => Promise.reject(new Error("claude could not be started: its files could not be downloaded")),
    );
    const error = await ask(fakeClaude, 1_000, undefined).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ClaudeAskError);
    expect((error as ClaudeAskError).kind).toBe("sdk");
    expect(starts).toBe(0);
  });

  test("a source checkout uses node_modules and the home copy is used only outside one", async () => {
    const root = await tempRoot("operad-usage-sdk-");
    const sourceDirectory = join(root, "source", "node_modules", "@anthropic-ai", "claude-agent-sdk");
    mkdirSync(sourceDirectory, { recursive: true });
    writeFileSync(
      join(sourceDirectory, "package.json"),
      JSON.stringify({
        name: CLAUDE_SDK_PACKAGE,
        version: "0.3.319",
        type: "module",
        exports: { ".": "./index.js" },
      }),
    );
    writeFileSync(join(sourceDirectory, "index.js"), "export function query() { throw new Error('unused'); }\n");
    expect(checkoutClaudeSdkEntry(join(root, "source"))).toBe(join(sourceDirectory, "index.js"));

    const home = join(root, "home");
    const packageDirectory = join(home, "plugins", "node_modules", "@anthropic-ai", "claude-agent-sdk");
    mkdirSync(packageDirectory, { recursive: true });
    writeFileSync(
      join(packageDirectory, "package.json"),
      JSON.stringify({
        name: CLAUDE_SDK_PACKAGE,
        version: "0.3.319",
        type: "module",
        exports: { ".": "./index.js" },
      }),
    );
    writeFileSync(join(packageDirectory, "index.js"), "export function query() { throw new Error('unused'); }\n");
    expect(claudeSdkEntry(home, join(root, "source"))).toBe(join(sourceDirectory, "index.js"));
    expect(claudeSdkEntry(home, join(root, "not-a-checkout"))).toBe(join(packageDirectory, "index.js"));
  });
});
