import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readProfile } from "../../../src/agents/access/index.ts";
import { workerEnvironment } from "../../../src/agents/worker/environment.ts";
import { cleanupTempRoots, tempRoot } from "../../support.ts";

afterAll(cleanupTempRoots);

afterEach(() => {
  for (const name of saved) delete process.env[name];
  saved.clear();
});

const saved = new Set<string>();

function setEnv(name: string, value: string): void {
  saved.add(name);
  process.env[name] = value;
}

describe("the explicit worker environment", () => {
  test("keeps pi and vertex provider credentials and other provider keys", () => {
    const names = [
      "ZAI_API_KEY",
      "HF_TOKEN",
      "CEREBRAS_API_KEY",
      "KIMI_API_KEY",
      "MOONSHOT_API_KEY",
      "MINIMAX_API_KEY",
      "NVIDIA_API_KEY",
      "FIREWORKS_API_KEY",
      "TOGETHER_API_KEY",
      "CLOUDFLARE_API_KEY",
      "AI_GATEWAY_API_KEY",
      "COPILOT_GITHUB_TOKEN",
      "CLOUD_ML_REGION",
      "CUSTOM_PROVIDER_KEY",
    ];
    for (const name of names) setEnv(name, `value-${name}`);
    const env = workerEnvironment();
    for (const name of names) expect(env[name]).toBe(`value-${name}`);
  });

  test("matches the environment names without case on every system", () => {
    setEnv("Path", "/a/windows/path");
    setEnv("bash_env", "/a/startup/file");
    const env = workerEnvironment();
    expect(env["Path"]).toBe("/a/windows/path");
    expect(env["bash_env"]).toBeUndefined();
  });

  test("keeps environment names interpolated from models.json", async () => {
    const root = await tempRoot();
    const modelsPath = join(root, "models.json");
    writeFileSync(
      modelsPath,
      JSON.stringify({
        providers: {
          custom: {
            apiKey: "$CUSTOM_MODELS_KEY",
            headers: { "X-Custom": "Bearer ${CUSTOM_HEADER_VALUE}" },
          },
        },
      }),
    );
    setEnv("CUSTOM_MODELS_KEY", "from-models-key");
    setEnv("CUSTOM_HEADER_VALUE", "from-models-header");
    setEnv("CUSTOM_UNREFERENCED_VALUE", "leave-out");
    const env = workerEnvironment(undefined, { modelsPath });
    expect(env["CUSTOM_MODELS_KEY"]).toBe("from-models-key");
    expect(env["CUSTOM_HEADER_VALUE"]).toBe("from-models-header");
    expect(env["CUSTOM_UNREFERENCED_VALUE"]).toBeUndefined();
  });

  test("takes profile env and overrides, and never passes shell start files or server markers", () => {
    setEnv("BASH_ENV", "/startup");
    setEnv("ENV", "/startup");
    setEnv("OPERAD_RUN", "run:step");
    setEnv("OPERAD_PRIVATE", "server-only");
    setEnv("OPERAD_TEST_FROM_SERVER", "server");
    const env = workerEnvironment(
      { FROM_ADAPTER: "adapter", FROM_PROFILE: "overridden" },
      { access: { env: { FROM_PROFILE: "profile", FROM_ACCESS_ONLY: "access" } } },
    );
    expect(env["FROM_PROFILE"]).toBe("overridden");
    expect(env["FROM_ACCESS_ONLY"]).toBe("access");
    expect(env["FROM_ADAPTER"]).toBe("adapter");
    expect(env["BASH_ENV"]).toBeUndefined();
    expect(env["ENV"]).toBeUndefined();
    expect(env["OPERAD_RUN"]).toBeUndefined();
    expect(env["OPERAD_PRIVATE"]).toBeUndefined();
    expect(env["OPERAD_TEST_FROM_SERVER"]).toBeUndefined();
  });

  test("the access profile has a typed env field that readProfile validates", () => {
    expect(readProfile({ env: { FOO: "bar" } })).toEqual({
      ok: true,
      profile: { env: { FOO: "bar" } },
    });
    expect(readProfile({ env: { FOO: 1 } })).toEqual({
      ok: false,
      message: "env must be an object of string values",
    });
    expect(readProfile({ env: [] })).toEqual({
      ok: false,
      message: "env must be an object of string values",
    });
  });
});
