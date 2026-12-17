import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readProfile } from "../../../src/agents/access/index.ts";
import { workerEnvironment } from "../../../src/agents/worker/environment.ts";
import { cleanupTempRoots, tempRoot } from "../../support.ts";

afterAll(cleanupTempRoots);

const saved = new Map<string, string | undefined>();

function setEnv(name: string, value: string): void {
  if (!saved.has(name)) saved.set(name, process.env[name]);
  process.env[name] = value;
}

afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  saved.clear();
});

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
      "CLOUDFLARE_ACCOUNT_ID",
      "CLOUDFLARE_GATEWAY_ID",
      "AI_GATEWAY_API_KEY",
      "COPILOT_GITHUB_TOKEN",
      "CLOUD_ML_REGION",
      "GCLOUD_PROJECT",
      "VERTEX_REGION_CLAUDE_3_5_SONNET",
    ];
    for (const name of names) setEnv(name, `value-${name}`);
    const env = workerEnvironment();
    for (const name of names) expect(env[name]).toBe(`value-${name}`);
  });

  test("keeps the cloud sign-in choices claude reads", () => {
    const names = [
      "CLAUDE_CODE_SKIP_BEDROCK_AUTH",
      "CLAUDE_CODE_SKIP_VERTEX_AUTH",
      "CLAUDE_CODE_SKIP_FOUNDRY_AUTH",
      "CLAUDE_CODE_SKIP_MANTLE_AUTH",
      "CLAUDE_CODE_SKIP_ANTHROPIC_AWS_AUTH",
      "CLAUDE_CODE_SKIP_ANTHROPIC_GOOGLE_CLOUD_AUTH",
      "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
      "CLAUDE_CODE_OAUTH_SCOPES",
      "AZURE_CLIENT_ID",
      "AZURE_TENANT_ID",
      "AZURE_CLIENT_SECRET",
      "CLOUDSDK_CONFIG",
    ];
    for (const name of names) setEnv(name, `value-${name}`);
    const env = workerEnvironment();
    for (const name of names) expect(env[name]).toBe(`value-${name}`);
  });

  test("does not pass unrelated server secrets or custom credential-looking names", () => {
    const names = [
      "DATABASE_PASSWORD",
      "STRIPE_SECRET_KEY",
      "NPM_TOKEN",
      "GITHUB_TOKEN",
      "CUSTOM_PROVIDER_KEY",
      "CLAUDE_CODE_SKIP_OTHER_AUTH",
    ];
    for (const name of names) setEnv(name, `secret-${name}`);
    const env = workerEnvironment();
    for (const name of names) expect(env[name]).toBeUndefined();
  });

  test("matches the environment names without case on every system", () => {
    setEnv("Path", "/a/windows/path");
    setEnv("bash_env", "/a/startup/file");
    const env = workerEnvironment();
    expect(env["Path"]).toBe("/a/windows/path");
    expect(env["bash_env"]).toBeUndefined();
  });

  test("overrides and deletes compare names without case", () => {
    setEnv("ZAI_API_KEY", "base");
    const overridden = workerEnvironment({ zai_api_key: "override" });
    expect(overridden["zai_api_key"]).toBe("override");
    expect(overridden["ZAI_API_KEY"]).toBeUndefined();
    const deleted = workerEnvironment({ zai_api_key: undefined });
    expect(deleted["ZAI_API_KEY"]).toBeUndefined();
    expect(deleted["zai_api_key"]).toBeUndefined();
  });

  test("keeps environment names interpolated from commented models.json", async () => {
    const root = await tempRoot();
    const modelsPath = join(root, "models.json");
    writeFileSync(
      modelsPath,
      [
        "// comment names $COMMENT_ONLY_NAME",
        "{",
        '  "providers": {',
        '    "custom": {',
        '      "apiKey": "$CUSTOM_MODELS_KEY",',
        '      "headers": { "X-Custom": "Bearer ${CUSTOM_HEADER_VALUE}" },',
        "    },",
        "  },",
        "}",
      ].join("\n"),
    );
    setEnv("CUSTOM_MODELS_KEY", "from-models-key");
    setEnv("CUSTOM_HEADER_VALUE", "from-models-header");
    setEnv("CUSTOM_UNREFERENCED_VALUE", "leave-out");
    setEnv("COMMENT_ONLY_NAME", "leave-comment");
    const env = workerEnvironment(undefined, { modelsPath });
    expect(env["CUSTOM_MODELS_KEY"]).toBe("from-models-key");
    expect(env["CUSTOM_HEADER_VALUE"]).toBe("from-models-header");
    expect(env["CUSTOM_UNREFERENCED_VALUE"]).toBeUndefined();
    expect(env["COMMENT_ONLY_NAME"]).toBeUndefined();
  });

  test("keeps the names an MCP server asks for, but no server marker or shell start file", () => {
    setEnv("NOTES_MCP_TOKEN", "for-notes");
    setEnv("OTHER_MCP_TOKEN", "not-asked");
    setEnv("OPERAD_PRIVATE", "server-only");
    setEnv("BASH_ENV", "/startup");
    const env = workerEnvironment(undefined, {
      mcpServers: [{ name: "notes", envVars: ["NOTES_MCP_TOKEN", "OPERAD_PRIVATE", "BASH_ENV"] }],
    });
    expect(env["NOTES_MCP_TOKEN"]).toBe("for-notes");
    expect(env["OTHER_MCP_TOKEN"]).toBeUndefined();
    expect(env["OPERAD_PRIVATE"]).toBeUndefined();
    expect(env["BASH_ENV"]).toBeUndefined();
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
