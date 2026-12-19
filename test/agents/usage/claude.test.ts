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
  claudeSdkEntry,
  createClaudeAsk,
  createClaudeSource,
  parseClaudeUsage,
  usageBlock,
  type ClaudeSession,
  type Snapshot,
} from "../../../src/agents/index.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../../support.ts";
import { fakeRunner, testEnv } from "./support.ts";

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

  test("the Claude title names the plan the answer gives, and nothing more", () => {
    const claude = SOURCES.find((source) => source.id === "claude");
    expect(claude?.titleOf?.(parseClaudeUsage(ANSWER))).toBe("Claude max");
    expect(claude?.titleOf?.(parseClaudeUsage({ subscription_type: "pro", rate_limits_available: false }))).toBe(
      "Claude pro",
    );
    expect(claude?.titleOf?.(parseClaudeUsage({ rate_limits_available: false }))).toBe("Claude");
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
    expect(usageBlock("Claude", parseClaudeUsage(ANSWER), 0)).toBe(
      ["**Claude**", "5h 95% · 7d 43%", "Sonnet · 7d 80%", "Fable · 7d 51%"].join("\n"),
    );
  });

  test("an Opus weekly window gets its own group line in the reply", () => {
    const snapshot = parseClaudeUsage({
      subscription_type: "max",
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 5 },
        seven_day: { utilization: 57 },
        seven_day_opus: { utilization: 100 },
      },
    });
    expect(usageBlock("Claude max", snapshot, 0)).toBe("**Claude max**\n5h 95% · 7d 43%\nOpus · 7d 0%");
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

  test("unused windows are no window; a used-up one is limited", () => {
    expect(
      parseClaudeUsage({ subscription_type: "max", rate_limits_available: true, rate_limits: { five_hour: null } }),
    ).toEqual({ plan: "max", windows: [], error: "claude gave no rate limit windows" });
    const usedUp = parseClaudeUsage({
      rate_limits_available: true,
      rate_limits: { five_hour: { utilization: 100 } },
    });
    expect(usageBlock("Claude", usedUp, 0)).toBe("**Claude**\n5h 0%");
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

  test("an ask that fails reports its reason and never throws", async () => {
    const fakeClaude = await fakeClaudeFile();
    const env = testEnv({ claudeCommand: fakeClaude });
    const timeout = createClaudeSource(() => Promise.reject(new ClaudeAskError("timeout", "slow")));
    expect(await timeout.read(env)).toEqual({ windows: [], error: "claude did not answer in time" });
    const broken = createClaudeSource(() => Promise.reject(new Error("boom")));
    expect(await broken.read(env)).toEqual({
      windows: [],
      error: "claude's usage answer could not be read",
    });
    const missing = createClaudeSource(() => {
      throw new ClaudeAskError("start", "missing");
    });
    expect(await missing.read(env)).toEqual({ windows: [], error: "claude could not be started" });
    const noReader = createClaudeSource(() => Promise.reject(new ClaudeAskError("sdk", "missing")));
    expect(await noReader.read(env)).toEqual({
      windows: [],
      error: "claude's usage reader is not installed",
    });
  });

  test("a reading whose answer changed under it is unknown, not a failed tick", async () => {
    const fakeClaude = await fakeClaudeFile();
    const source = createClaudeSource(() => Promise.resolve({ something_else: true }));
    expect(usageBlock("Claude", await source.read(testEnv({ claudeCommand: fakeClaude })), 0)).toBe(
      "**Claude**\nclaude gave usage in a shape this plugin does not know",
    );
  });

  test("a command that is not on the machine is missing and not a subscription", async () => {
    const missing = fakeRunner({ missing: ["claude"] });
    const claude = SOURCES.find((source) => source.id === "claude");
    expect(await claude?.available(testEnv({ runner: missing }))).toBe(false);
    expect(await claude?.available(testEnv())).toBe(true);
    expect(await claude?.read(testEnv({ runner: missing }))).toEqual({
      windows: [],
      error: "claude command is missing",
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

  test("a session that does not answer is closed and its reading says so", async () => {
    const fakeClaude = await fakeClaudeFile();
    const counts = { asks: 0, closes: 0 };
    const clock = manualClock();
    const ask = createClaudeAsk(() => Promise.resolve(fakeSession(() => new Promise<never>(() => undefined), counts)));
    const promise = ask(fakeClaude, 5, undefined, clock);
    await clock.when(() => clock.pending > 0);
    clock.fireTimeouts();
    const error = await promise.catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ClaudeAskError);
    expect((error as ClaudeAskError).kind).toBe("timeout");
    expect(counts).toEqual({ asks: 1, closes: 1 });
  });

  test("a session whose ask throws is closed too", async () => {
    const fakeClaude = await fakeClaudeFile();
    const counts = { asks: 0, closes: 0 };
    const ask = createClaudeAsk(() =>
      Promise.resolve(fakeSession(() => Promise.reject(new Error("no answer")), counts)),
    );
    await expect(ask(fakeClaude, 1_000, undefined)).rejects.toBeInstanceOf(ClaudeAskError);
    expect(counts.closes).toBe(1);
  });

  test("a claude that fails to start is a start failure, not an unread answer", async () => {
    const fakeClaude = await fakeClaudeFile();
    const counts = { asks: 0, closes: 0 };
    const ask = createClaudeAsk(() =>
      Promise.resolve({
        ...fakeSession(() => Promise.resolve(ANSWER), counts),
        started: () => Promise.reject(new Error("spawn claude ENOENT")),
      }),
    );
    const error = await ask(fakeClaude, 1_000, undefined).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ClaudeAskError);
    expect((error as ClaudeAskError).kind).toBe("start");
    expect(counts).toEqual({ asks: 0, closes: 1 });
  });

  test("a claude that does not start in time is a timeout, and is closed", async () => {
    const fakeClaude = await fakeClaudeFile();
    const counts = { asks: 0, closes: 0 };
    const clock = manualClock();
    const ask = createClaudeAsk(() =>
      Promise.resolve({
        ...fakeSession(() => Promise.resolve(ANSWER), counts),
        started: () => new Promise<never>(() => undefined),
      }),
    );
    const promise = ask(fakeClaude, 5, undefined, clock);
    await clock.when(() => clock.pending > 0);
    clock.fireTimeouts();
    const error = await promise.catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ClaudeAskError);
    expect((error as ClaudeAskError).kind).toBe("timeout");
    expect(counts).toEqual({ asks: 0, closes: 1 });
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

  test("the home's claude plugin install is searched for the SDK entry", async () => {
    const home = await tempRoot("operad-usage-sdk-");
    const project = join(home, "plugins");
    const packageDirectory = join(project, "node_modules", "@anthropic-ai", "claude-agent-sdk");
    mkdirSync(packageDirectory, { recursive: true });
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "operad-plugins", private: true }));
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
    expect(claudeSdkEntry(home)).toBe(join(packageDirectory, "index.js"));
  });
});
