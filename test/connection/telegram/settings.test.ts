import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runDoctor, type DoctorOptions } from "../../../src/cli/doctor.ts";
import type { ServiceHost } from "../../../src/cli/service.ts";
import {
  DEFAULT_BOT,
  TELEGRAM_SETTINGS,
  readBotName,
  readTelegramSettings,
  readTelegramToken,
  removeTelegramToken,
  telegramSecretPath,
  telegramSettings,
  telegramSettingsPath,
  telegramStatus,
  writeBotName,
  writeTelegramToken,
} from "../../../src/connection/telegram/index.ts";
import { cleanupTempRoots, tempRoot } from "../../support.ts";

afterAll(cleanupTempRoots);

const host = (): ServiceHost => ({
  platform: "linux",
  uid: 1,
  userHome: "/nowhere",
  run: () => Promise.resolve({ code: 3, out: "inactive\n" }),
  write: () => undefined,
  remove: () => undefined,
  exists: () => false,
});

async function doctorLines(home: string) {
  const lines = await runDoctor({
    home,
    port: 8766,
    service: { platform: "linux", label: "l", program: ["bun", "x"], home, port: 8766, path: "" },
    host: host(),
    path: "",
    portFree: () => Promise.resolve(true),
  } satisfies DoctorOptions);
  return new Map(lines.map((line) => [line.check, line]));
}

describe("the Telegram settings", () => {
  test("the defaults are the approved ones", () => {
    expect(telegramSettings({})).toEqual({ users: [], bot: DEFAULT_BOT });
    expect(DEFAULT_BOT).toBe("default");
  });

  test("the schema file in the package says what the settings schema says", () => {
    const strip = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(strip)
        : typeof value === "object" && value !== null
          ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, strip(item)]))
          : value;
    const file = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "..", "..", "src", "connection", "telegram", "telegram.schema.json"), "utf8"),
    ) as Record<string, unknown>;
    const { $schema, $id, title, description, ...schema } = file;
    expect([typeof $schema, typeof $id, typeof title, typeof description]).toEqual([
      "string",
      "string",
      "string",
      "string",
    ]);
    expect(strip(schema)).toEqual(strip(TELEGRAM_SETTINGS) as Record<string, unknown>);
  });

  test("the home settings file is off when missing and validates its fields", async () => {
    const root = await tempRoot();
    const missing = await readTelegramSettings(root);
    expect(missing.ok).toBe(true);
    expect(missing.settings).toEqual({ users: [], bot: "default" });
    writeFileSync(telegramSettingsPath(root), JSON.stringify({ users: [42, 42, 43], bot: " helper " }));
    const read = await readTelegramSettings(root);
    expect(read.ok).toBe(true);
    expect(read.settings).toEqual({ users: [42, 43], bot: "helper" });
    for (const bad of [
      "[]",
      "{",
      JSON.stringify({ users: "42" }),
      JSON.stringify({ users: [0] }),
      JSON.stringify({ bot: "" }),
      JSON.stringify({ other: 1 }),
    ]) {
      writeFileSync(telegramSettingsPath(root), bad);
      expect((await readTelegramSettings(root)).ok).toBe(false);
    }
  });
});

describe("the Telegram token", () => {
  test("lives in the home secret with mode 0600, and never in telegram.json", async () => {
    const root = await tempRoot();
    await writeTelegramToken(root, "test-token");
    expect((await readTelegramToken(root))?.reveal()).toBe("test-token");
    expect(statSync(telegramSecretPath(root)).mode & 0o777).toBe(0o600);
    expect(existsSync(telegramSettingsPath(root))).toBe(false);
    writeFileSync(telegramSettingsPath(root), JSON.stringify({ users: [42] }));
    expect(readFileSync(telegramSettingsPath(root), "utf8")).not.toContain("test-token");
    await removeTelegramToken(root);
    expect(await readTelegramToken(root)).toBeUndefined();
  });

  test("an unreadable secret file is reported without showing its contents", async () => {
    const root = await tempRoot();
    await writeTelegramToken(root, "test-token-secret");
    writeFileSync(telegramSecretPath(root), "{ not json test-token-secret");
    const error = await readTelegramToken(root).catch((caught: unknown) => caught);
    expect(String(error)).toContain("not valid JSON");
    expect(String(error)).not.toContain("test-token-secret");
  });
});

describe("Telegram status and doctor", () => {
  test("off with no token, connected with a bot name, and not connected without one", async () => {
    const root = await tempRoot();
    expect(await telegramStatus(root)).toMatchObject({ ok: true, on: false, connected: false });
    await writeTelegramToken(root, "test-token-not-real");
    expect(await telegramStatus(root)).toMatchObject({ ok: false, on: true, connected: false });
    writeBotName(root, "my_bot");
    expect(readBotName(root)).toBe("my_bot");
    const status = await telegramStatus(root);
    expect(status).toMatchObject({ ok: true, on: true, connected: true });
    expect(status.detail).toContain("@my_bot");
    expect(status.detail).not.toContain("test-token-not-real");
  });

  test("doctor has a telegram line that says off, connected or not connected, never the token", async () => {
    const root = await tempRoot();
    writeFileSync(join(root, "agents.json"), JSON.stringify({ agents: { pi: {} } }));
    expect((await doctorLines(root)).get("telegram")).toMatchObject({ ok: true });
    expect((await doctorLines(root)).get("telegram")?.detail).toContain("off");
    await writeTelegramToken(root, "test-token-not-real");
    const notConnected = await doctorLines(root);
    expect(notConnected.get("telegram")).toMatchObject({ ok: false });
    expect(notConnected.get("telegram")?.detail).toContain("not connected");
    expect(notConnected.get("telegram")?.detail).not.toContain("test-token-not-real");
    writeBotName(root, "my_bot");
    const connected = await doctorLines(root);
    expect(connected.get("telegram")).toMatchObject({ ok: true });
    expect(connected.get("telegram")?.detail).toContain("connected as @my_bot");
    expect(connected.get("telegram")?.detail).not.toContain("test-token-not-real");
  });
});
