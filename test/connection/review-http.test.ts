/** The person starts a bot's review and turns its automatic review on and off over HTTP, through the apps' generated requests. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { botsSettingsPath, type BotEffects, type ReviewOutcome, type ReviewStart } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { httpFixture, raw } from "./http-support.ts";

afterAll(cleanupTempRoots);

describe("a review over HTTP", () => {
  test("starts one as the person; while it runs another starts nothing", async () => {
    const started: [string, ReviewStart][] = [];
    let running = false;
    const f = await httpFixture({
      reviews: {
        start: (bot, how) => {
          if (running) return undefined;
          running = true;
          started.push([bot, how]);
          return Promise.resolve<ReviewOutcome>({ proposed: 0, expired: 0, read: 0 });
        },
      },
    });
    expect(await f.api.startReview("helper")).toEqual({ started: true });
    expect(await f.api.startReview("helper")).toEqual({ started: false });
    expect(started).toEqual([["helper", "person"]]);
    // A bot that does not exist, and an agent session's token, are refused.
    const missing = await f.api.startReview("nobody").catch((error: unknown) => error);
    expect(missing instanceof OperadApiError && missing.status).toBe(404);
    expect((await raw(f, "POST", "/v1/bots/helper/review", f.session)).status).toBe(401);
    await f.stop();
  });

  test("a server without reviews refuses", async () => {
    const f = await httpFixture();
    const refused = await f.api.startReview("helper").catch((error: unknown) => error);
    expect(refused instanceof OperadApiError && refused.status).toBe(409);
    expect(refused instanceof Error && refused.message).toBe("Bots cannot reflect on this server.");
    await f.stop();
  });

  test("a bot says whether it reviews by itself, and a change turns it on and off in bots.json", async () => {
    const effects: BotEffects = { applied: () => undefined, removed: () => Promise.resolve(), unended: () => 0 };
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const f = await httpFixture({ botEffects: effects, home });
    expect((await f.api.readBot("helper")).autoReview).toBeUndefined();
    expect((await f.api.changeBot("helper", { autoReview: true })).autoReview).toBe(true);
    expect(JSON.parse(readFileSync(botsSettingsPath(home), "utf8"))).toMatchObject({ bots: { helper: { autoReview: true } } });
    expect((await f.api.readBot("helper")).autoReview).toBe(true);
    expect((await f.api.changeBot("helper", { autoReview: false })).autoReview).toBeUndefined();
    await f.stop();
  });
});
