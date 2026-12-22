import { describe, expect, test } from "bun:test";
import { makeAdapter, makeHomeAdapters } from "../../src/cli/adapters.ts";

interface Configured {
  readonly options: {
    readonly home?: string | undefined;
    readonly model?: string | undefined;
  };
}

describe("making an agent adapter", () => {
  test("passes the configured model to each adapter and the home to pi and claude", () => {
    for (const name of ["claude", "codex", "grok", "agy", "radian", "pi"]) {
      const adapter = makeAdapter(name, { home: "/tmp/a-home", model: "a/model" });
      const options = (adapter as unknown as Configured).options;
      expect(options.model, name).toBe("a/model");
      if (name === "pi" || name === "claude") expect(options.home, name).toBe("/tmp/a-home");
    }
  });

  test("leaves the model unset when the settings name none", () => {
    const adapter = makeAdapter("claude");
    expect((adapter as unknown as Configured).options.model).toBeUndefined();
  });

  test("passes agy the person's read-only tool list", () => {
    const adapter = makeAdapter("agy", { readOnlyTools: ["read_file"] });
    expect(Reflect.get((adapter as unknown as Configured).options, "readOnlyTools")).toEqual(["read_file"]);
  });

  test("refuses an agent name no adapter has", () => {
    expect(() => makeAdapter("nobody")).toThrow('no agent is named "nobody"');
  });

  test("refuses pi without a home", () => {
    expect(() => makeAdapter("pi")).toThrow("the pi agent needs the home");
  });

  test("makes the home's adapters with each agent's configured model", () => {
    const settings = {
      agents: {
        pi: {
          sessions: 3,
          wallTimeSecs: 7200,
          stallSecs: 900,
          model: "opencode-go/deepseek-v4.1-flash",
        },
        claude: { sessions: 2, wallTimeSecs: 7200, stallSecs: 900, model: "sonnet" },
      },
    };
    const [pi, claude] = makeHomeAdapters(["pi", "claude"], settings, "/tmp/home");
    expect((pi as unknown as Configured).options).toMatchObject({
      home: "/tmp/home",
      model: "opencode-go/deepseek-v4.1-flash",
    });
    expect((claude as unknown as Configured).options).toMatchObject({ home: "/tmp/home", model: "sonnet" });
  });

  test("makes agy's adapter with the person's read-only tool list from the home's settings", () => {
    const settings = {
      agents: {
        agy: { sessions: 2, wallTimeSecs: 7200, stallSecs: 900, model: "gemini-4-neon-high", readOnlyTools: ["read_file"] },
      },
    };
    const [agy] = makeHomeAdapters(["agy"], settings, "/tmp/home");
    expect((agy as unknown as Configured).options).toMatchObject({
      model: "gemini-4-neon-high",
      readOnlyTools: ["read_file"],
    });
  });
});
