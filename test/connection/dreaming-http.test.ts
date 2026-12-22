/** The person starts Dreaming of a bot and turns it on and off over HTTP, through the apps' generated requests. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { botsSettingsPath, DREAMING_WAITS_LINE, DreamingRefused, type BotEffects } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { httpFixture, raw } from "./http-support.ts";

afterAll(cleanupTempRoots);

describe("Dreaming over HTTP", () => {
  test("starts it for the bot; while it runs another starts nothing; while a proposal waits it is refused with the reason", async () => {
    const asked: string[] = [];
    let waits = false;
    const f = await httpFixture({
      dreaming: {
        request: (bot) => {
          if (waits) throw new DreamingRefused(DREAMING_WAITS_LINE);
          asked.push(bot);
          return asked.length === 1;
        },
      },
    });
    expect(await f.api.startDreaming("helper")).toEqual({ started: true });
    expect(await f.api.startDreaming("helper")).toEqual({ started: false });
    expect(asked).toEqual(["helper", "helper"]);
    waits = true;
    const refused = await f.api.startDreaming("helper").catch((error: unknown) => error);
    expect(refused instanceof OperadApiError && [refused.status, refused.message]).toEqual([409, "Answer what Dreaming proposed before it runs again."]);
    const missing = await f.api.startDreaming("nobody").catch((error: unknown) => error);
    expect(missing instanceof OperadApiError && missing.status).toBe(404);
    expect((await raw(f, "POST", "/v1/bots/helper/dreaming", f.session)).status).toBe(401);
    await f.stop();
  });

  test("a server without it refuses", async () => {
    const f = await httpFixture();
    const refused = await f.api.startDreaming("helper").catch((error: unknown) => error);
    expect(refused instanceof OperadApiError && [refused.status, refused.message]).toEqual([409, "this server has no Dreaming"]);
    await f.stop();
  });

  test("a bot says whether it is on, and a change turns it on and off in bots.json", async () => {
    const effects: BotEffects = { applied: () => undefined, removed: () => Promise.resolve(), unended: () => 0 };
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const f = await httpFixture({ botEffects: effects, home });
    expect((await f.api.readBot("helper")).dreaming).toBeUndefined();
    expect((await f.api.changeBot("helper", { dreaming: true })).dreaming).toBe(true);
    expect(JSON.parse(readFileSync(botsSettingsPath(home), "utf8"))).toMatchObject({ bots: { helper: { dreaming: true } } });
    expect((await f.api.readBot("helper")).dreaming).toBe(true);
    expect((await f.api.changeBot("helper", { dreaming: false })).dreaming).toBeUndefined();
    await f.stop();
  });
});
