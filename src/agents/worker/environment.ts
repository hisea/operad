/**
 * The environment a worker child gets: an explicit allowlist of what agents
 * need to start and sign in (including every provider credential pi and
 * vertex/claude know, plus names interpolated from models.json), the profile's
 * typed `env`, and the adapter's configured overrides. Variables a shell or
 * runtime would load on its own (BASH_ENV, ENV) and the server's private
 * markers are never included.
 */

import { readFileSync } from "node:fs";
import { isRecord } from "../../platform/support.ts";

const BASE_NAMES = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "USERNAME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "TZ",
  "TMPDIR",
  "TMP",
  "TEMP",
  "SystemRoot",
  "windir",
  "SystemDrive",
  "ComSpec",
  "PATHEXT",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramData",
  "LOCALAPPDATA",
  "APPDATA",
  "SSH_AUTH_SOCK",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "DBUS_SESSION_BUS_ADDRESS",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "OPERAD_HOME",
  "CLOUD_ML_REGION",
  "CLOUDFLARE_API_KEY",
  "COPILOT_GITHUB_TOKEN",
  "AI_GATEWAY_API_KEY",
  "HF_TOKEN",
  "ZAI_API_KEY",
  "ZAI_CODING_CN_API_KEY",
  "CEREBRAS_API_KEY",
  "KIMI_API_KEY",
  "MINIMAX_API_KEY",
  "MINIMAX_CN_API_KEY",
  "MOONSHOT_API_KEY",
  "NVIDIA_API_KEY",
  "FIREWORKS_API_KEY",
  "TOGETHER_API_KEY",
  "BASETEN_API_KEY",
  "ANT_LING_API_KEY",
  "QWEN_TOKEN_PLAN_TEAM_API_KEY",
  "QWEN_TOKEN_PLAN_API_KEY",
  "QWEN_TOKEN_PLAN_TEAM_CN_API_KEY",
  "QWEN_TOKEN_PLAN_CN_API_KEY",
  "QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY",
  "QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY",
  "TYPESAFE_API_KEY",
  "RADIUS_API_KEY",
  "META_API_KEY",
  "XIAOMI_API_KEY",
  "XIAOMI_TOKEN_PLAN_CN_API_KEY",
  "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
  "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
].map((name) => name.toLowerCase());

const PREFIXES = [
  "claude_",
  "anthropic_",
  "pi_",
  "openai_",
  "codex_",
  "gemini_",
  "google_",
  "groq_",
  "openrouter_",
  "deepseek_",
  "mistral_",
  "xai_",
  "azure_",
  "aws_",
  "opencode_",
  "ollama_",
  "lc_",
  "bun_",
  "git_",
  "xdg_",
];

const CREDENTIAL_SUFFIXES = [
  "_api_key",
  "_token",
  "_key",
  "_secret",
  "_password",
  "_credentials",
  "_credential",
  "_pat",
  "_auth",
];

const NEVER = ["bash_env", "env", "operad_run", "operad_run_home"];

function allowed(name: string): boolean {
  const lower = name.toLowerCase();
  if (NEVER.includes(lower)) return false;
  if (lower.startsWith("operad_") && lower !== "operad_home") return false;
  if (BASE_NAMES.includes(lower)) return true;
  if (PREFIXES.some((prefix) => lower.startsWith(prefix))) return true;
  return CREDENTIAL_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

function quotedNamesFrom(value: unknown, found: Set<string>): void {
  if (typeof value === "string") {
    for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g)) {
      const name = match[1] ?? match[2];
      if (name !== undefined) found.add(name);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) quotedNamesFrom(item, found);
    return;
  }
  if (isRecord(value)) {
    for (const item of Object.values(value)) quotedNamesFrom(item, found);
  }
}

/** Names interpolated from the pi models.json of this run, when one exists. */
function modelsEnvironmentNames(input: unknown): ReadonlySet<string> {
  const names = new Set<string>();
  if (!isRecord(input)) return names;
  const path = input["modelsPath"];
  if (typeof path !== "string" || path.length === 0) return names;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    quotedNamesFrom(parsed, names);
  } catch {
    // No models file, or one that cannot be read: no extra names.
  }
  return names;
}

function profileEnvironment(input: unknown): Readonly<Record<string, unknown>> {
  if (!isRecord(input)) return {};
  const access = input["access"];
  if (!isRecord(access)) return {};
  const env = access["env"];
  if (isRecord(env)) return env;
  const environment = access["environment"];
  return isRecord(environment) ? environment : {};
}

export function workerEnvironment(
  overrides?: Readonly<Record<string, string | undefined>>,
  input?: unknown,
): Record<string, string> {
  const env: Record<string, string> = {};
  const modelsNames = modelsEnvironmentNames(input);
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (!allowed(name) && !modelsNames.has(name)) continue;
    env[name] = value;
  }
  for (const [name, value] of Object.entries(profileEnvironment(input))) {
    if (typeof value !== "string" || NEVER.includes(name.toLowerCase())) continue;
    env[name] = value;
  }
  for (const [name, value] of Object.entries(overrides ?? {})) {
    if (value === undefined || NEVER.includes(name.toLowerCase())) {
      delete env[name];
    } else {
      env[name] = value;
    }
  }
  for (const name of Object.keys(env)) {
    if (NEVER.includes(name.toLowerCase())) delete env[name];
  }
  return env;
}

/** Profile and adapter environment entries to apply around an in-process test run. */
export function workerEnvironmentEntries(
  overrides?: Readonly<Record<string, string | undefined>>,
  input?: unknown,
): ReadonlyArray<readonly [string, string | undefined]> {
  const entries = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(profileEnvironment(input))) {
    if (typeof value !== "string" || NEVER.includes(name.toLowerCase())) continue;
    entries.set(name, value);
  }
  for (const [name, value] of Object.entries(overrides ?? {})) {
    if (NEVER.includes(name.toLowerCase())) continue;
    entries.set(name, value);
  }
  return [...entries];
}
