/** A person's client adds, changes and removes the tool servers of a bot; the secrets stay apart and are never given back. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { botsSettingsPath, mcpSecretsPath, readHomeBots, type BotEffects } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { httpFixture, raw } from "./http-support.ts";

afterAll(cleanupTempRoots);

const SECRET = "s3cret-value-9f2c";

async function admin() {
  const effects: BotEffects = { applied: () => undefined, removed: () => Promise.resolve(), unended: () => 0 };
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const f = await httpFixture({ botEffects: effects, home, userHome: join(root, "user") });
  return { f, home };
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

const FILES = { name: "files", command: "npx", args: ["-y", "@scope/files@1.2.3"], env: [{ name: "API_KEY", value: SECRET }] };

describe("a person adds a server in the settings", () => {
  test("the bot has it, its secret is in a file of mode 600 and nowhere else, and no answer gives it back", async () => {
    const { f, home } = await admin();
    const made = await f.api.makeBot({ name: "Tools", agent: "fake", servers: [FILES] });
    expect(made.mcpServers).toEqual([{ name: "files", command: "npx", args: ["-y", "@scope/files@1.2.3"], envNames: ["API_KEY"] }]);
    expect((await f.api.readBot(made.id)).mcpServers).toEqual(made.mcpServers);
    expect((await f.api.listBots()).bots.find((bot) => bot.id === made.id)?.mcpServers).toEqual(made.mcpServers);

    const file = readFileSync(botsSettingsPath(home), "utf8");
    expect(file).not.toContain(SECRET);
    expect(JSON.parse(file)).toMatchObject({ bots: { [made.id]: { mcpServers: { files: { command: "npx", envNames: ["API_KEY"] } } } } });
    const secrets = mcpSecretsPath(home);
    expect(JSON.parse(readFileSync(secrets, "utf8"))).toEqual({ [made.id]: { files: { API_KEY: SECRET } } });
    expect(statSync(secrets).mode & 0o777).toBe(0o600);

    for (const path of ["/v1/bots", `/v1/bots/${made.id}`]) {
      expect(await (await raw(f, "GET", path, f.token)).text()).not.toContain(SECRET);
    }
    // The file the person edits by hand is read the same way.
    const read = await readHomeBots(home);
    expect(read.ok && read.bots.find((bot) => bot.id === made.id)?.mcpServers).toEqual(made.mcpServers);
    await f.stop();
  });

  test("a change without the value keeps the one kept, a new value replaces it, and a name left out takes its secret away", async () => {
    const { f, home } = await admin();
    const made = await f.api.makeBot({ name: "Tools", agent: "fake", servers: [FILES] });
    const secrets = (): unknown => JSON.parse(readFileSync(mcpSecretsPath(home), "utf8"));
    await f.api.changeBot(made.id, { servers: [{ ...FILES, args: ["-y", "@scope/files@1.2.4"], env: [{ name: "API_KEY" }] }] });
    expect(secrets()).toEqual({ [made.id]: { files: { API_KEY: SECRET } } });
    expect((await f.api.readBot(made.id)).mcpServers?.[0]?.args).toEqual(["-y", "@scope/files@1.2.4"]);
    await f.api.changeBot(made.id, { servers: [{ ...FILES, env: [{ name: "API_KEY", value: "another-one" }] }] });
    expect(secrets()).toEqual({ [made.id]: { files: { API_KEY: "another-one" } } });
    await f.api.changeBot(made.id, { servers: [{ ...FILES, env: [{ name: "OTHER", value: "other-value-1" }] }] });
    expect(secrets()).toEqual({ [made.id]: { files: { OTHER: "other-value-1" } } });
    // Settings that do not name the servers leave them as they are.
    await f.api.changeBot(made.id, { name: "Tools two" });
    expect((await f.api.readBot(made.id)).mcpServers).toHaveLength(1);
    // An empty list removes them all, and their secrets with them.
    const none = await f.api.changeBot(made.id, { servers: [] });
    expect(none.mcpServers).toBeUndefined();
    expect(readFileSync(mcpSecretsPath(home), "utf8")).not.toContain("other-value-1");
    expect(JSON.parse(readFileSync(botsSettingsPath(home), "utf8")).bots[made.id].mcpServers).toBeUndefined();
    await f.stop();
  });

  test("an entry of the file of secrets that breaks its schema is named, never its value, and the person repairs it by giving the values again", async () => {
    const { f, home } = await admin();
    const made = await f.api.makeBot({ name: "Tools", agent: "fake", servers: [FILES] });
    writeFileSync(mcpSecretsPath(home), JSON.stringify({ [made.id]: { files: { API_KEY: "tiny" } } }));
    const refused = await refusedWith(f.api.changeBot(made.id, { servers: [{ ...FILES, env: [{ name: "API_KEY" }] }] }));
    expect(refused.message).toContain("a value of API_KEY that is not a text of 6 to 20000 characters");
    expect(refused.message).not.toContain("tiny");
    await f.api.changeBot(made.id, { servers: [FILES] });
    expect(JSON.parse(readFileSync(mcpSecretsPath(home), "utf8"))).toEqual({ [made.id]: { files: { API_KEY: SECRET } } });
    await f.stop();
  });

  test("a value shorter than 6 characters is refused as a secret, with the reason, and nothing is written", async () => {
    const { f, home } = await admin();
    const refused = await refusedWith(f.api.makeBot({ name: "Tools", agent: "fake", servers: [{ ...FILES, env: [{ name: "API_KEY", value: "abcde" }] }] }));
    expect(refused.field).toBe("mcpServers");
    expect(refused.message).toContain("6 to 20000 characters");
    expect(refused.message).toContain("cannot be hidden");
    expect(existsSync(mcpSecretsPath(home))).toBe(false);
    await f.stop();
  });

  test("a value kept for no name is refused, and removing the bot removes its secrets", async () => {
    const { f, home } = await admin();
    const refused = await refusedWith(f.api.makeBot({ name: "Tools", agent: "fake", servers: [{ ...FILES, env: [{ name: "API_KEY" }] }] }));
    expect(refused.field).toBe("mcpServers");
    expect(refused.message).toContain("API_KEY has no value kept");
    expect((await f.api.listBots()).bots.map((bot) => bot.id)).toEqual(["helper"]);
    const made = await f.api.makeBot({ name: "Tools", agent: "fake", servers: [FILES] });
    await f.api.deleteBot(made.id);
    expect(readFileSync(mcpSecretsPath(home), "utf8")).not.toContain(SECRET);
    await f.stop();
  });

  test("a pasted mcpServers text is the same as a list", async () => {
    const { f } = await admin();
    const made = await f.api.makeBot({
      name: "Pasted",
      agent: "fake",
      serversText: JSON.stringify({ mcpServers: { files: { command: "npx", args: ["-y", "@scope/files@1.2.3"], env: { API_KEY: SECRET } } } }),
    });
    expect(made.mcpServers).toEqual([{ name: "files", command: "npx", args: ["-y", "@scope/files@1.2.3"], envNames: ["API_KEY"] }]);
    const both = await refusedWith(f.api.changeBot(made.id, { servers: [], serversText: "{}" }));
    expect(both.field).toBe("mcpServers");
    await f.stop();
  });
});

describe("a person turns a server off and on, and adds servers to the ones the bot has", () => {
  test("a server turned off keeps its place and its secret, the answer and bots.json say off, and on again takes it away", async () => {
    const { f, home } = await admin();
    const made = await f.api.makeBot({ name: "Tools", agent: "fake", servers: [FILES] });
    const off = await f.api.changeBot(made.id, { servers: [{ ...FILES, env: [{ name: "API_KEY" }], off: true }] });
    expect(off.mcpServers).toEqual([{ name: "files", command: "npx", args: ["-y", "@scope/files@1.2.3"], envNames: ["API_KEY"], off: true }]);
    expect((await f.api.readBot(made.id)).mcpServers).toEqual(off.mcpServers);
    expect(JSON.parse(readFileSync(botsSettingsPath(home), "utf8")).bots[made.id].mcpServers.files.off).toBe(true);
    expect(JSON.parse(readFileSync(mcpSecretsPath(home), "utf8"))).toEqual({ [made.id]: { files: { API_KEY: SECRET } } });
    const read = await readHomeBots(home);
    expect(read.ok && read.bots.find((bot) => bot.id === made.id)?.mcpServers).toEqual(off.mcpServers);
    const on = await f.api.changeBot(made.id, { servers: [{ ...FILES, env: [{ name: "API_KEY" }] }] });
    expect(on.mcpServers?.[0]?.off).toBeUndefined();
    expect(JSON.parse(readFileSync(botsSettingsPath(home), "utf8")).bots[made.id].mcpServers.files.off).toBeUndefined();
    await f.stop();
  });

  test("pasted servers to add come after the ones the bot has, which keep their secrets and stay off", async () => {
    const { f, home } = await admin();
    const made = await f.api.makeBot({ name: "Tools", agent: "fake", servers: [FILES] });
    await f.api.changeBot(made.id, { servers: [{ ...FILES, env: [{ name: "API_KEY" }], off: true }] });
    const other = "other-secret-77";
    const added = await f.api.changeBot(made.id, {
      addServersText: JSON.stringify({ mcpServers: { notes: { command: "uvx", args: ["notes-server==0.4.1"], env: { NOTES_KEY: other } } } }),
    });
    expect(added.mcpServers).toEqual([
      { name: "files", command: "npx", args: ["-y", "@scope/files@1.2.3"], envNames: ["API_KEY"], off: true },
      { name: "notes", command: "uvx", args: ["notes-server==0.4.1"], envNames: ["NOTES_KEY"] },
    ]);
    expect(JSON.parse(readFileSync(mcpSecretsPath(home), "utf8"))).toEqual({ [made.id]: { files: { API_KEY: SECRET }, notes: { NOTES_KEY: other } } });
    expect(JSON.stringify(added)).not.toContain(other);
    await f.stop();
  });

  test("a name the bot has already, or servers to add with the whole list, are refused and nothing changes", async () => {
    const { f, home } = await admin();
    const made = await f.api.makeBot({ name: "Tools", agent: "fake", servers: [FILES] });
    const before = readFileSync(botsSettingsPath(home), "utf8");
    const same = await refusedWith(f.api.changeBot(made.id, { addServersText: JSON.stringify({ files: { command: "npx", args: ["-y", "other@2.0.0"] } }) }));
    expect(same).toMatchObject({ field: "mcpServers", message: 'server "files": another server has the same name' });
    const both = await refusedWith(f.api.changeBot(made.id, { servers: [], addServersText: "{}" }));
    expect(both).toMatchObject({ field: "mcpServers", message: "give all the servers or the ones to add, not both" });
    const floating = await refusedWith(f.api.changeBot(made.id, { addServersText: JSON.stringify({ x: { command: "npx", args: ["x@latest"] } }) }));
    expect(floating.message).toContain("is not a fixed version");
    expect(readFileSync(botsSettingsPath(home), "utf8")).toBe(before);
    await f.stop();
  });
});

describe("what is refused", () => {
  test("a version that floats and a web address are each refused with the reason, and the secret is not in the line", async () => {
    const { f, home } = await admin();
    const env = [{ name: "API_KEY", value: SECRET }];
    const latest = await refusedWith(f.api.makeBot({ name: "A", agent: "fake", servers: [{ name: "x", command: "npx", args: ["x@latest"], env }] }));
    expect(latest).toMatchObject({ field: "mcpServers" });
    expect(latest.message).toContain("is not a fixed version");
    const range = await refusedWith(f.api.makeBot({ name: "A", agent: "fake", servers: [{ name: "x", command: "uvx", args: ["x>=1.0"], env }] }));
    expect(range.message).toContain("version");
    const none = await refusedWith(f.api.makeBot({ name: "A", agent: "fake", servers: [{ name: "x", command: "bunx", args: ["x"], env }] }));
    expect(none.message).toContain("has no version");
    const web = await refusedWith(
      f.api.makeBot({ name: "A", agent: "fake", serversText: JSON.stringify({ x: { url: "https://example.com/mcp", headers: { Authorization: SECRET } } }) }),
    );
    expect(web.message).toContain("web address");
    for (const refused of [latest, range, none, web]) expect(JSON.stringify(refused)).not.toContain(SECRET);
    expect((await f.api.listBots()).bots.map((bot) => bot.id)).toEqual(["helper"]);
    expect(existsSync(botsSettingsPath(home))).toBe(false);
    expect(existsSync(mcpSecretsPath(home))).toBe(false);
    await f.stop();
  });

  test("a setting that breaks nothing else changes nothing when one server of the list is refused", async () => {
    const { f, home } = await admin();
    const made = await f.api.makeBot({ name: "Tools", agent: "fake", servers: [FILES] });
    const before = readFileSync(botsSettingsPath(home), "utf8");
    await refusedWith(f.api.changeBot(made.id, { servers: [FILES, { name: "bad", command: "npx", args: ["bad@^1.0.0"] }] }));
    expect(readFileSync(botsSettingsPath(home), "utf8")).toBe(before);
    expect((await f.api.readBot(made.id)).mcpServers).toHaveLength(1);
    await f.stop();
  });
});

describe("no session of a bot or a task writes the list", () => {
  test("an agent session's token is refused on every call that could, and nothing is written", async () => {
    const { f, home } = await admin();
    const body = JSON.stringify({ servers: [{ name: "files", command: "npx", args: ["files@1.2.3"] }] });
    for (const [method, path] of [
      ["POST", "/v1/bots"],
      ["PATCH", "/v1/bots/helper"],
    ] as const) {
      const text = method === "POST" ? JSON.stringify({ name: "Mine", agent: "fake", ...JSON.parse(body) }) : body;
      expect((await raw(f, method, path, f.session, text)).status, `${method} ${path}`).toBe(401);
    }
    expect(existsSync(botsSettingsPath(home))).toBe(false);
    expect((await f.api.readBot("helper")).mcpServers).toBeUndefined();
    writeFileSync(join(home, "marker"), "");
    await f.stop();
  });
});
