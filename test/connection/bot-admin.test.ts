import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OperadApiError, readEvents, type ChangeEvent } from "../../desktop/src/api/operad-api.ts";
import { API, schemaProblem } from "../../src/connection/api.ts";
import { botsSettingsPath, type BotEffects, getBot } from "../../src/index.ts";
import { START_PROJECT_SKILL } from "../../src/bots/manage.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { httpFixture, raw, type HttpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

interface Admin {
  readonly f: HttpFixture;
  readonly home: string;
  readonly userHome: string;
  readonly removed: string[];
  readonly unended: Map<string, number>;
}

async function admin(): Promise<Admin> {
  const removed: string[] = [];
  const unended = new Map<string, number>();
  const effects: BotEffects = {
    applied: () => undefined,
    removed: (id) => {
      removed.push(id);
      return Promise.resolve();
    },
    unended: (id) => unended.get(id) ?? 0,
  };
  const root = await tempRoot();
  const home = join(root, "home");
  const userHome = join(root, "user");
  mkdirSync(home, { recursive: true });
  mkdirSync(userHome, { recursive: true });
  const f = await httpFixture({ botEffects: effects, home, userHome });
  return { f, home, userHome, removed, unended };
}

async function refusedWith(work: Promise<unknown>): Promise<OperadApiError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof OperadApiError) return error;
    throw error;
  }
  throw new Error("the request was not refused");
}

const fileOf = (a: Admin): unknown => JSON.parse(readFileSync(botsSettingsPath(a.home), "utf8"));

describe("who may change a bot", () => {
  test("an agent session's token is refused, and nothing is written or changed", async () => {
    const a = await admin();
    const { f } = a;
    for (const [method, path, body] of [
      ["POST", "/v1/bots", JSON.stringify({ name: "Mine", agent: "fake" })],
      ["PATCH", "/v1/bots/helper", JSON.stringify({ name: "Other" })],
      ["DELETE", "/v1/bots/helper", undefined],
      ["GET", "/v1/bots/options", undefined],
    ] as const) {
      const response = await raw(f, method, path, f.session, body);
      expect(response.status, `${method} ${path}`).toBe(401);
    }
    expect(existsSync(botsSettingsPath(a.home))).toBe(false);
    expect((await f.api.listBots()).bots.map((bot) => bot.id)).toEqual(["helper"]);
    await f.stop();
  });
});

describe("making, changing and removing a bot over HTTP", () => {
  test("POST makes a bot, answers it, and bots.json and the lists have it", async () => {
    const a = await admin();
    const { f } = a;
    const made = await f.api.makeBot({ name: "写作助手", agent: "fake", model: "small", access: "plan" });
    expect(made).toEqual({
      id: expect.stringMatching(/^bot-[0-9a-f]{6}$/) as unknown as string,
      name: "写作助手",
      agent: "fake",
      model: "small",
      folder: join(a.home, "bots"),
      access: "plan",
      skillPaths: [START_PROJECT_SKILL],
      chat: expect.stringMatching(/^bot-bot-[0-9a-f]{6}$/) as unknown as string,
    });
    expect(await f.api.readBot(made.id)).toEqual(made);
    expect((await f.api.listBots()).bots.map((bot) => bot.id)).toContain(made.id);
    expect(fileOf(a)).toEqual({ bots: { [made.id]: { name: "写作助手", agent: "fake", model: "small", access: "plan", skillPaths: ["operad:skills/start-project"] } } });
    await f.stop();
  });

  test("GET also answers effort, folder, access and skillPaths", async () => {
    const a = await admin();
    const { f } = a;
    const skill = join(a.userHome, "s");
    mkdirSync(skill);
    writeFileSync(join(skill, "SKILL.md"), "---\ndescription: d\n---\n");
    const made = await f.api.makeBot({ name: "Full", agent: "fake", folder: join(a.home, "elsewhere"), skillPaths: [skill] });
    expect(await f.api.readBot(made.id)).toMatchObject({
      folder: join(a.home, "elsewhere"),
      access: "edits",
      skillPaths: [skill],
    });
    // The bot made by hand in the fixture has none of effort and shows the defaults.
    expect(await f.api.readBot("helper")).toMatchObject({ access: "edits", skillPaths: [] });
    expect((await f.api.readBot("helper")).effort).toBeUndefined();
    f.bots.apply({ ...getBot(f.store, "helper"), effort: "high" });
    expect((await f.api.readBot("helper")).effort).toBe("high");
    await f.stop();
  });

  test("PATCH changes what it names, a null clears the model and the effort, and a rename keeps id and folder", async () => {
    const a = await admin();
    const { f } = a;
    const made = await f.api.makeBot({ name: "Writer", agent: "fake", model: "small" });
    const renamed = await f.api.changeBot(made.id, { name: "Poet", access: "plan" });
    expect(renamed).toMatchObject({ id: "writer", name: "Poet", folder: made.folder, model: "small", access: "plan" });
    const cleared = await f.api.changeBot(made.id, { model: null });
    expect(cleared.model).toBeUndefined();
    expect((await f.api.readBot(made.id)).model).toBeUndefined();
    expect(fileOf(a)).toEqual({ bots: { writer: { name: "Poet", agent: "fake", access: "plan", skillPaths: ["operad:skills/start-project"] } } });
    const missing = await refusedWith(f.api.changeBot("nobody", { name: "x" }));
    expect([missing.status, missing.message]).toEqual([404, 'there is no bot "nobody"']);
    await f.stop();
  });

  test("DELETE takes the bot out of bots.json and the lists and stops its reply; the folder stays", async () => {
    const a = await admin();
    const { f } = a;
    const made = await f.api.makeBot({ name: "Gone", agent: "fake" });
    const removed = await f.api.deleteBot(made.id);
    expect(removed.id).toBe(made.id);
    expect(fileOf(a)).toEqual({ bots: {} });
    expect((await f.api.listBots()).bots.map((bot) => bot.id)).toEqual(["helper"]);
    expect(a.removed).toEqual([made.id]);
    expect(existsSync(join(made.folder ?? "", made.id, "memory"))).toBe(true);
    expect((await refusedWith(f.api.readBot(made.id))).status).toBe(404);
    await f.stop();
  });

  test("DELETE is refused while the bot has a task that has not ended", async () => {
    const a = await admin();
    const { f } = a;
    const made = await f.api.makeBot({ name: "Busy", agent: "fake" });
    a.unended.set(made.id, 2);
    const refused = await refusedWith(f.api.deleteBot(made.id));
    expect([refused.status, refused.message, refused.field]).toEqual([
      409,
      'bot "Busy" has a task that has not ended, so it stays',
      undefined,
    ]);
    expect((await f.api.readBot(made.id)).id).toBe(made.id);
    expect(a.removed).toEqual([]);
    await f.stop();
  });
});

describe("refusals carry the field", () => {
  test("a name used, a folder used, an agent unknown, an effort unknown, a skill without SKILL.md and a folder that cannot be made", async () => {
    const a = await admin();
    const { f } = a;
    const made = await f.api.makeBot({ name: "First", agent: "fake", folder: join(a.home, "one") });
    const refuse = async (work: Promise<unknown>): Promise<[number, string | undefined, string]> => {
      const error = await refusedWith(work);
      return [error.status, error.field, error.message];
    };
    expect(await refuse(f.api.makeBot({ name: "first", agent: "fake" }))).toEqual([
      409,
      "name",
      'there is already a bot named "First"',
    ]);
    expect(await refuse(f.api.makeBot({ name: "Two", agent: "fake", folder: join(a.home, "one") }))).toEqual([
      409,
      "folder",
      'bot "First" uses this folder',
    ]);
    expect(await refuse(f.api.makeBot({ name: "Two", agent: "claude" }))).toEqual([
      409,
      "agent",
      'this server does not run an agent named "claude"',
    ]);
    expect(await refuse(f.api.makeBot({ name: "Two", agent: "fake", effort: "low" }))).toEqual([
      409,
      "effort",
      "fake has no effort levels",
    ]);
    const bare = join(a.userHome, "bare");
    mkdirSync(bare);
    expect(await refuse(f.api.makeBot({ name: "Two", agent: "fake", skillPaths: [bare] }))).toEqual([
      409,
      "skillPaths",
      `"${bare}" has no SKILL.md`,
    ]);
    writeFileSync(join(a.home, "a-file"), "x");
    const folder = await refuse(f.api.makeBot({ name: "Two", agent: "fake", folder: join(a.home, "a-file", "in") }));
    expect(folder.slice(0, 2)).toEqual([409, "folder"]);
    expect(await refuse(f.api.changeBot(made.id, { name: "HELPER" }))).toEqual([
      409,
      "name",
      'there is already a bot named "helper"',
    ]);
    // None of them wrote anything.
    expect(Object.keys((fileOf(a) as { bots: object }).bots)).toEqual([made.id]);
    await f.stop();
  });

  test("a file that does not read is not written over", async () => {
    const a = await admin();
    const { f } = a;
    writeFileSync(botsSettingsPath(a.home), "{ nope");
    const error = await refusedWith(f.api.makeBot({ name: "New", agent: "fake" }));
    expect(error.status).toBe(409);
    expect(error.field).toBeUndefined();
    expect(error.message).toStartWith(`${botsSettingsPath(a.home)} is not valid JSON`);
    expect(error.message).toEndWith(", so nothing was changed");
    expect(readFileSync(botsSettingsPath(a.home), "utf8")).toBe("{ nope");
    await f.stop();
  });

  test("a body the description does not allow is refused before the bot is touched", async () => {
    const a = await admin();
    const { f } = a;
    const post = (body: unknown) => raw(f, "POST", "/v1/bots", f.token, JSON.stringify(body));
    expect((await post({ agent: "fake" })).status).toBe(400);
    expect((await post({ name: "x", agent: "fake", access: "root" })).status).toBe(400);
    expect((await post({ name: "x", agent: "fake", model: null })).status).toBe(400);
    // The check of the description names the setting too, so a form shows the line there.
    const ask = await post({ name: "x", agent: "fake", access: "ask" });
    expect(ask.status).toBe(400);
    expect(await ask.json()).toEqual({ message: '"access" must be one of plan, edits, full', field: "access" });
    const nameless = await post({ agent: "fake" });
    expect(await nameless.json()).toEqual({ message: 'the body needs "name"', field: "name" });
    expect((await post({ name: "x", agent: "fake", colour: "red" })).status).toBe(400);
    const patch = (body: unknown) => raw(f, "PATCH", "/v1/bots/helper", f.token, JSON.stringify(body));
    expect((await patch({ name: null })).status).toBe(400);
    expect((await patch({ model: null })).status).toBe(200);
    await f.stop();
  });
});

describe("what a bot's settings give its chat", () => {
  test("a message opens the chat at the bot's level, and the next message after a change gets the new one", async () => {
    const a = await admin();
    const { f } = a;
    const made = await f.api.makeBot({ name: "Level", agent: "fake", access: "plan" });
    await f.api.sendMessage(made.chat, { text: "one" });
    const first = await f.adapter.session();
    expect(first.request.access.level).toBe("plan");
    first.end();
    await f.api.changeBot(made.id, { access: "full" });
    // The change alone leaves the stored chat as it was; the next message brings it in line.
    expect((await f.chats.get(made.chat))?.access.level).toBe("plan");
    await new Promise<void>((resolve, reject) => {
      const stream = f.chats.stream(made.chat, { after: 0 });
      void (async () => {
        try {
          for await (const event of stream) if (event.type === "message" && event.message.role === "agent") break;
          resolve();
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      })();
    });
    await f.api.sendMessage(made.chat, { text: "two" });
    const second = await f.adapter.session();
    expect(second.request.access.level).toBe("full");
    second.end();
    await f.stop();
  });
});

describe("what a form needs", () => {
  test("GET /v1/bots/options answers the agents, the default folder and the skills", async () => {
    const a = await admin();
    const { f } = a;
    const skills = join(a.userHome, ".agents", "skills", "reader");
    mkdirSync(skills, { recursive: true });
    writeFileSync(join(skills, "SKILL.md"), "---\nname: reader\ndescription: Reads things.\n  More.\n---\n");
    const options = await f.api.readBotOptions();
    expect(options).toEqual({
      agents: [
        { name: "fake", access: ["plan", "edits", "full"], efforts: [], skills: false, models: ["small"], modelOptions: [{ value: "small" }], typed: false },
        { name: "pi", access: ["plan", "edits", "full"], efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"], skills: true, models: [], modelOptions: [], typed: true },
      ],
      folder: join(a.home, "bots"),
      skills: [
        { name: "start-project", description: expect.stringContaining("make something") as unknown as string, path: START_PROJECT_SKILL, newBots: true },
        { name: "reader", description: "Reads things.", path: skills },
      ],
    });
    // The id `options` is not a bot's: its path answers the options, and a bot of that name is made as options-2.
    const made = await f.api.makeBot({ name: "Options", agent: "fake" });
    expect(made.id).toBe("options-2");
    await f.stop();
  });
});

describe("the change stream", () => {
  test("says bot for a bot made, changed and removed", async () => {
    const a = await admin();
    const { f } = a;
    const abort = new AbortController();
    const events = readEvents<ChangeEvent>(await f.api.changeEvents(undefined, abort.signal));
    const next = async (): Promise<ChangeEvent> => {
      const result = await events.next();
      if (result.done === true) throw new Error("the stream ended");
      expect(schemaProblem(API, { $ref: "#/components/schemas/ChangeEvent" }, result.value.data, "the event")).toBeUndefined();
      return result.value.data;
    };
    const made = await f.api.makeBot({ name: "Watched", agent: "fake" });
    expect(await next()).toEqual({ type: "bot", bot: "watched" });
    await f.api.changeBot(made.id, { access: "plan" });
    expect(await next()).toEqual({ type: "bot", bot: "watched" });
    await f.api.changeBot(made.id, { name: "Watched too" });
    expect(await next()).toEqual({ type: "bot", bot: "watched" });
    await f.api.deleteBot(made.id);
    expect(await next()).toEqual({ type: "bot", bot: "watched" });
    abort.abort();
    await f.stop();
  });
});
