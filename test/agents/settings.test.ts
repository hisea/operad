import { afterAll, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import {
  agentSettingsFor,
  defaultAgentNames,
  agentsSettingsPath,
  DEFAULT_AGENT_STALL_SECS,
  DEFAULT_AGENT_WALL_TIME_SECS,
  MAX_AGENT_WALL_TIME_SECS,
  readAgentsSettings,
} from "../../src/agents/index.ts";

afterAll(cleanupTempRoots);

async function homeWith(text: string): Promise<string> {
  const home = await tempRoot("operad-agents-settings-");
  await Bun.write(agentsSettingsPath(home), text);
  return home;
}

describe("reading the home's agents settings", () => {
  test("a missing file is empty settings, and an unlisted agent gets the defaults", async () => {
    const home = await tempRoot("operad-agents-settings-");
    const read = await readAgentsSettings(home);
    expect(read).toEqual({ ok: true, settings: { agents: {}, noFile: true } });
    if (!read.ok) return;
    expect(agentSettingsFor(read.settings, "claude")).toEqual({
      wallTimeSecs: DEFAULT_AGENT_WALL_TIME_SECS,
      stallSecs: DEFAULT_AGENT_STALL_SECS,
    });
  });

  test.each([
    ["no agents.json", undefined, ["claude", "pi", "codex", "grok", "agy"]],
    ["a file that names none", "{}", ["claude", "pi", "codex"]],
    ["a file that names some", JSON.stringify({ agents: { grok: {}, pi: {} } }), ["grok", "pi"]],
  ])("the agents of a home with %s", async (_name, text, names) => {
    const read = await readAgentsSettings(text === undefined ? await tempRoot("operad-agents-settings-") : await homeWith(text));
    expect(defaultAgentNames(read.settings)).toEqual(names);
  });

  test("a valid file keeps every field and fills omitted ones with the defaults", async () => {
    const home = await homeWith(
      JSON.stringify({
        agents: {
          claude: { wallTimeSecs: 120, stallSecs: 30, model: "sonnet" },
          codex: { model: "gpt-5" },
        },
      }),
    );
    const read = await readAgentsSettings(home);
    expect(read).toEqual({
      ok: true,
      settings: {
        agents: {
          claude: { wallTimeSecs: 120, stallSecs: 30, model: "sonnet" },
          codex: {
            wallTimeSecs: DEFAULT_AGENT_WALL_TIME_SECS,
            stallSecs: DEFAULT_AGENT_STALL_SECS,
            model: "gpt-5",
          },
        },
      },
    });
  });

  test("a file from an older version that has sessions is read as before, names who has it and is left as it is", async () => {
    const text = JSON.stringify({ agents: { claude: { sessions: 2, stallSecs: 30 }, pi: { sessions: "many" }, codex: {} } });
    const home = await homeWith(text);
    const read = await readAgentsSettings(home);
    expect(read).toEqual({
      ok: true,
      settings: {
        agents: {
          claude: { wallTimeSecs: DEFAULT_AGENT_WALL_TIME_SECS, stallSecs: 30 },
          pi: { wallTimeSecs: DEFAULT_AGENT_WALL_TIME_SECS, stallSecs: DEFAULT_AGENT_STALL_SECS },
          codex: { wallTimeSecs: DEFAULT_AGENT_WALL_TIME_SECS, stallSecs: DEFAULT_AGENT_STALL_SECS },
        },
      },
      oldSessions: ["claude", "pi"],
    });
    expect(await readFile(agentsSettingsPath(home), "utf8")).toBe(text);
  });

  test("agy's read-only tool list is kept as written", async () => {
    const home = await homeWith(JSON.stringify({ agents: { agy: { readOnlyTools: ["read_file"] } } }));
    const read = await readAgentsSettings(home);
    expect(read.ok).toBe(true);
    expect(agentSettingsFor(read.settings, "agy").readOnlyTools).toEqual(["read_file"]);
  });

  test("an empty object is valid empty settings", async () => {
    const home = await homeWith("{}");
    expect(await readAgentsSettings(home)).toEqual({ ok: true, settings: { agents: {} } });
  });

  const bad: readonly (readonly [string, string, string])[] = [
    ["invalid JSON", "{", "is not valid JSON"],
    ["not an object", "[]", "must be a JSON object"],
    ["unknown root field", '{"model":"x"}', 'unknown field "model"'],
    ["agents not an object", '{"agents":[]}', "agents must be an object"],
    ["empty agent name", '{"agents":{"":{"sessions":1}}}', "non-empty string"],
    ["agent entry not an object", '{"agents":{"claude":"x"}}', "agents.claude must be an object"],
    ["unknown agent setting", '{"agents":{"claude":{"count":1}}}', "agents.claude.count is not an agent setting"],
    ["wall time zero", '{"agents":{"claude":{"wallTimeSecs":0}}}', "wallTimeSecs must be a positive number"],
    ["wall time too long", `{"agents":{"claude":{"wallTimeSecs":${MAX_AGENT_WALL_TIME_SECS + 1}}}}`, "wallTimeSecs must be at most"],
    ["stall negative", '{"agents":{"claude":{"stallSecs":-1}}}', "stallSecs must be a positive number"],
    ["stall string", '{"agents":{"claude":{"stallSecs":"5"}}}', "stallSecs must be a positive number"],
    ["model empty", '{"agents":{"claude":{"model":""}}}', "model must be a non-empty string"],
    ["model blank", '{"agents":{"claude":{"model":"   "}}}', "model must be a non-empty string"],
    ["model not a string", '{"agents":{"claude":{"model":5}}}', "model must be a non-empty string"],
    ["read-only tools for another agent", '{"agents":{"claude":{"readOnlyTools":["read_file"]}}}', "agents.claude.readOnlyTools is read only for agy"],
    ["read-only tools empty", '{"agents":{"agy":{"readOnlyTools":[]}}}', "readOnlyTools must be a non-empty list of tool names"],
    ["read-only tools not names", '{"agents":{"agy":{"readOnlyTools":["read_file",5]}}}', "readOnlyTools must be a non-empty list of tool names"],
    ["read-only tools repeated", '{"agents":{"agy":{"readOnlyTools":["read_file","read_file"]}}}', "readOnlyTools names read_file more than once"],
  ];

  for (const [title, text, detail] of bad) {
    test(`refuses: ${title}, naming the file`, async () => {
      const home = await homeWith(text);
      const read = await readAgentsSettings(home);
      expect(read.ok).toBe(false);
      if (read.ok) return;
      expect(read.settings).toEqual({ agents: {} });
      expect(read.message).toContain(agentsSettingsPath(home));
      expect(read.message).toContain(detail);
    });
  }
});

describe("the JSON Schema beside the reader", () => {
  test("names the same fields, defaults and bounds the reader enforces", async () => {
    const path = fileURLToPath(new URL("../../src/agents/agents.schema.json", import.meta.url));
    const schema = JSON.parse(await readFile(path, "utf8")) as {
      properties?: {
        agents?: {
          additionalProperties?: {
            properties?: Record<string, { minimum?: number; maximum?: number; default?: number; type?: string; minLength?: number }>;
          };
        };
      };
    };
    const fields = schema.properties?.agents?.additionalProperties?.properties;
    expect(fields?.["sessions"]).toMatchObject({ deprecated: true });
    expect(fields?.["wallTimeSecs"]).toMatchObject({
      minimum: 1,
      maximum: MAX_AGENT_WALL_TIME_SECS,
      default: DEFAULT_AGENT_WALL_TIME_SECS,
    });
    expect(fields?.["stallSecs"]).toMatchObject({ minimum: 1, default: DEFAULT_AGENT_STALL_SECS });
    expect(fields?.["model"]).toMatchObject({ type: "string", minLength: 1 });
    expect(fields?.["readOnlyTools"]).toMatchObject({ type: "array", minItems: 1 });
  });
});
