import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BOT_FIELDS, DEFAULT_MEMORY_CAPS, readHomeBots, validateBotsSettings } from "../../src/bots/index.ts";
import { entryOf } from "../../src/bots/manage.ts";
import { displayNameProblem } from "../../src/bots/settings.ts";
import { runDoctor, type DoctorLine } from "../../src/cli/doctor.ts";
import { startServe } from "../../src/cli/serve.ts";
import type { ServiceHost, ServiceSpec } from "../../src/cli/service.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

async function homeWith(text: string): Promise<string> {
  const home = await tempRoot();
  writeFileSync(join(home, "bots.json"), text);
  return home;
}

/** What doctor says of a home, with no service there. */
function doctorOf(home: string): Promise<readonly DoctorLine[]> {
  const host: ServiceHost = {
    platform: "linux",
    uid: 1,
    userHome: "/nowhere",
    run: () => Promise.resolve({ code: 3, out: "inactive\n" }),
    write: () => undefined,
    remove: () => undefined, read: () => undefined, list: () => [],
    exists: () => false,
  };
  const service: ServiceSpec = { platform: "linux", label: "l", program: ["bun", "x"], home, port: 8766, path: "" };
  return runDoctor({ home, port: 8766, service, host, path: "", portFree: () => Promise.resolve(true) });
}

describe("reading the home's bots settings", () => {
  test("a folder that is the home itself, or under it, reads back as written", () => {
    for (const folder of ["/h/.operad", "/h/.operad/notes"]) {
      const bot = { id: "ada", name: "ada", folder, ownFolder: folder, agent: "fake", skillPaths: [], createdAt: 0, updatedAt: 0 };
      const [read] = validateBotsSettings("/h/.operad", { bots: { ada: entryOf(bot, "/h/.operad") } });
      expect([read?.folder, read?.ownFolder]).toEqual([folder, folder]);
    }
  });

  test("is validated against its schema and names the file on a bad value", async () => {
    const bad: readonly (readonly [string, string, string])[] = [
      ["invalid JSON", "{", "is not valid JSON"],
      ["not an object", "[]", "must be a JSON object"],
      ["unknown root field", '{"other":1}', 'other: is not a bot setting'],
      ["schema not a string", '{"$schema":1}', "$schema: must be a string"],
      ["bots not an object", '{"bots":[]}', "bots: must be an object"],
      ["bad name", '{"bots":{"Bad":{"agent":"fake"}}}', "bots.Bad:"],
      ["entry not an object", '{"bots":{"helper":"x"}}', "bots.helper: must be an object"],
      ["unknown bot field", '{"bots":{"helper":{"agent":"fake","other":1}}}', "bots.helper.other: is not a bot setting"],
      ["missing agent", '{"bots":{"helper":{"folder":"f"}}}', "bots.helper.agent: must be a non-empty string"],
      ["empty agent", '{"bots":{"helper":{"agent":"  "}}}', "bots.helper.agent: must be a non-empty string"],
      ["empty folder", '{"bots":{"helper":{"folder":"","agent":"fake"}}}', "bots.helper.folder: must be a non-empty string"],
      ["empty model", '{"bots":{"helper":{"agent":"fake","model":""}}}', "bots.helper.model: must be a non-empty string"],
      ["effort not a string", '{"bots":{"helper":{"agent":"fake","effort":2}}}', "bots.helper.effort: must be a non-empty string"],
      ["skill paths not a list", '{"bots":{"helper":{"agent":"fake","skillPaths":"x"}}}', "bots.helper.skillPaths: must be a list"],
      ["empty skill path", '{"bots":{"helper":{"agent":"fake","skillPaths":[""]}}}', "bots.helper.skillPaths[0]: must be a non-empty string"],
    ];
    for (const [title, text, detail] of bad) {
      const home = await homeWith(text);
      const read = await readHomeBots(home);
      expect(read.ok, title).toBe(false);
      if (read.ok) continue;
      expect(read.message, title).toContain(join(home, "bots.json"));
      expect(read.message, title).toContain(detail);
    }
  });

  test("a missing file is no bots and a valid file resolves folders and fields", async () => {
    const empty = await tempRoot();
    expect(await readHomeBots(empty)).toEqual({ ok: true, bots: [], memoryCaps: DEFAULT_MEMORY_CAPS });
    const home = await tempRoot();
    const parsed = validateBotsSettings(home, {
      bots: {
        helper: { agent: "fake", model: "small", effort: "high", skillPaths: ["skills"] },
        other: { folder: "folder", agent: "fake" },
      },
    });
    expect(parsed).toEqual([
      {
        id: "helper",
        name: "helper",
        folder: join(home, "bots"),
        ownFolder: join(home, "bots", "helper"),
        agent: "fake",
        model: "small",
        effort: "high",
        skillPaths: ["skills"],
      },
      {
        id: "other",
        name: "other",
        folder: join(home, "folder"),
        ownFolder: join(home, "folder"),
        agent: "fake",
        skillPaths: [],
      },
    ]);
  });

  test("serve at start and doctor refuse the same bad file, with the path shown as ~ by doctor", async () => {
    const home = await homeWith(
      JSON.stringify({ bots: { helper: { folder: "", agent: "fake" } } }),
    );
    const expected = await readHomeBots(home);
    expect(expected.ok).toBe(false);
    if (expected.ok) return;
    await expect(startServe({ home, port: 0, log: () => undefined })).rejects.toThrow(
      expected.message,
    );
    const lines = await doctorOf(home);
    expect(lines.find((line) => line.check === "bots settings")).toEqual({
      ok: false,
      check: "bots settings",
      detail: expected.message.replace(join(home, "bots.json"), "~/bots.json"),
    });
  });

  test("doctor says which writable folder of the knowledge base is refused", async () => {
    const home = await homeWith(JSON.stringify({ knowledgeBase: { writable: ["../out"] } }));
    const lines = await doctorOf(home);
    expect(lines.find((line) => line.check === "bots settings")).toEqual({
      ok: false,
      check: "bots settings",
      detail: "~/bots.json knowledgeBase.writable[0]: must name a folder inside the knowledge base",
    });
  });

  test("the JSON Schema beside the reader names the same fields and bounds", async () => {
    const path = fileURLToPath(new URL("../../src/bots/bots.schema.json", import.meta.url));
    const schema = JSON.parse(readFileSync(path, "utf8")) as {
      $id?: string;
      additionalProperties?: boolean;
      properties?: {
        bots?: {
          additionalProperties?: {
            anyOf?: readonly { readonly required?: readonly string[] }[];
            properties?: Record<string, unknown>;
          };
        };
      };
    };
    expect(schema.$id).toBe("https://operad.io/schemas/bots.schema.json");
    expect(schema.additionalProperties).toBe(false);
    const bot = schema.properties?.bots?.additionalProperties;
    expect(bot?.anyOf).toBeDefined();
    expect(Object.keys(bot?.properties ?? {}).sort()).toEqual([...BOT_FIELDS].sort());
    const requiredGroups = (bot?.anyOf ?? []).map((rule) => rule.required ?? []);
    expect(requiredGroups).toEqual([["agent"], ["harness"]]);
    const home = await tempRoot();
    for (const group of requiredGroups) {
      for (const key of group) {
        expect(BOT_FIELDS.has(key)).toBe(true);
        expect(validateBotsSettings(home, { bots: { helper: { [key]: "fake" } } })).toHaveLength(1);
      }
    }
    expect(() => validateBotsSettings(home, { bots: { helper: { folder: "f" } } })).toThrow(
      /agent/,
    );
  });

  test("the schema takes the names the server takes: trimmed first, then 1 to 60 characters on one line", () => {
    const path = fileURLToPath(new URL("../../src/bots/bots.schema.json", import.meta.url));
    const schema = JSON.parse(readFileSync(path, "utf8")) as {
      properties: { bots: { additionalProperties: { properties: { name: { pattern: string; minLength?: number; maxLength?: number } } } } };
    };
    const { pattern, minLength = 0, maxLength = Infinity } = schema.properties.bots.additionalProperties.properties.name;
    const bySchema = (name: string): boolean =>
      [...name].length >= minLength && [...name].length <= maxLength && new RegExp(pattern, "u").test(name);
    const long = "\u{1F600}".repeat(60);
    const taken = ["a", "Ada Lovelace", "\u5c0f\u660e", long, `     ${long}  `, "\n\tAda\r\n", "a b".padEnd(59, "c")];
    const refused = ["", "   ", `${long}a`, "a\nb", "a\tb", "a\u0007", "\u0085a", "a\u2028b"];
    for (const name of [...taken, ...refused]) {
      expect([name, bySchema(name), displayNameProblem(name) === undefined]).toEqual([
        name,
        taken.includes(name),
        taken.includes(name),
      ]);
    }
  });
});
