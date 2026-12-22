/**
 * The environment a worker child gets: an explicit list of names agents need
 * to start and sign in (the provider variables pi-ai and Claude Code read,
 * plus names interpolated from models.json and names a request's MCP servers
 * list in `envVars`), the profile's typed `env`, and the adapter's configured
 * overrides. Variables a shell or runtime would load
 * on its own (BASH_ENV, ENV) and the server's private markers are never
 * included.
 */

import { readFileSync } from "node:fs";
import { isRecord } from "../../platform/support.ts";

/** What any process needs to start and reach the network. */
const SYSTEM_NAMES = [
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
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "LC_NUMERIC",
  "LC_TIME",
  "LC_MONETARY",
  "LC_PAPER",
  "LC_NAME",
  "LC_ADDRESS",
  "LC_TELEPHONE",
  "LC_MEASUREMENT",
  "LC_IDENTIFICATION",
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
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "OPERAD_HOME",
  "BUN_INSTALL",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
];

/**
 * The names pi-ai, Claude Code and the cloud sign-in libraries they carry read
 * to choose a provider and sign in to it. Tests remove them from their own
 * environment (test/preload.ts), so none reaches a real provider with them.
 */
export const PROVIDER_NAMES: readonly string[] = [
  "AI_GATEWAY_API_KEY",
  "ANT_LING_API_KEY",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_OAUTH_TOKEN",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "ANTHROPIC_ORGANIZATION_ID",
  "ANTHROPIC_SERVICE_ACCOUNT_ID",
  "ANTHROPIC_WORKSPACE_ID",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_PROFILE",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "AWS_BEARER_TOKEN_BEDROCK",
  "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
  "AWS_CONTAINER_CREDENTIALS_FULL_URI",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
  "AWS_ROLE_ARN",
  "AWS_ENDPOINT_URL",
  "AWS_ENDPOINT_URL_BEDROCK",
  "AWS_ENDPOINT_URL_BEDROCK_RUNTIME",
  "AWS_USE_FIPS_ENDPOINT",
  "AWS_CA_BUNDLE",
  "AWS_CONTAINER_AUTHORIZATION_TOKEN",
  "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
  "AWS_EC2_METADATA_SERVICE_ENDPOINT",
  "AWS_EC2_METADATA_SERVICE_ENDPOINT_MODE",
  "AWS_ECS_EC2",
  "AWS_ECS_FARGATE",
  "AWS_EXECUTION_ENV",
  "AWS_LAMBDA_FUNCTION_NAME",
  "AWS_ENDPOINT_URL_SIGNIN",
  "AWS_ENDPOINT_URL_SSO",
  "AWS_ENDPOINT_URL_SSO_OIDC",
  "AWS_ENDPOINT_URL_STS",
  "AWS_WORKSPACE_ID",
  "AWS_BEDROCK_SKIP_AUTH",
  "AWS_BEDROCK_FORCE_HTTP1",
  "AWS_BEDROCK_FORCE_CACHE",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_DEPLOYMENT_NAME_MAP",
  "AZURE_OPENAI_BASE_URL",
  "AZURE_OPENAI_RESOURCE_NAME",
  "AZURE_OPENAI_API_VERSION",
  "BASETEN_API_KEY",
  "CEREBRAS_API_KEY",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_API_KEY",
  "CLOUDFLARE_GATEWAY_ID",
  "COPILOT_GITHUB_TOKEN",
  "DEEPSEEK_API_KEY",
  "FIREWORKS_API_KEY",
  "GCLOUD_PROJECT",
  "GEMINI_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_API_KEY",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_CLOUD_WORKSTATIONS",
  "GROQ_API_KEY",
  "HF_TOKEN",
  "KIMI_API_KEY",
  "KIMI_CODE_OAUTH_HOST",
  "KIMI_OAUTH_HOST",
  "META_API_KEY",
  "MINIMAX_API_KEY",
  "MINIMAX_CN_API_KEY",
  "MISTRAL_API_KEY",
  "MOONSHOT_API_KEY",
  "NVIDIA_API_KEY",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT_ID",
  "OPENCODE_API_KEY",
  "OPENROUTER_API_KEY",
  "QWEN_TOKEN_PLAN_API_KEY",
  "QWEN_TOKEN_PLAN_CN_API_KEY",
  "QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY",
  "QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY",
  "QWEN_TOKEN_PLAN_TEAM_API_KEY",
  "QWEN_TOKEN_PLAN_TEAM_CN_API_KEY",
  "RADIUS_API_KEY",
  "TOGETHER_API_KEY",
  "TYPESAFE_API_KEY",
  "XAI_API_KEY",
  "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
  "XIAOMI_TOKEN_PLAN_CN_API_KEY",
  "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
  "XIAOMI_API_KEY",
  "ZAI_API_KEY",
  "ZAI_CODING_CN_API_KEY",
  "PI_CACHE_RETENTION",
  "PI_CODING_AGENT",
  "PI_CODING_AGENT_DIR",
  "PI_OFFLINE",
  "PI_SKIP_VERSION_CHECK",
  "PI_PACKAGE_DIR",
  "PI_SELF_UPDATE_COMMAND",
  "PI_OAUTH_CALLBACK_HOST",
  "AI_AGENT",
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_CERT_STORE",
  "CLAUDE_CODE_CLIENT_CERT",
  "CLAUDE_CODE_CLIENT_KEY",
  "CLAUDE_CODE_CLIENT_KEY_PASSPHRASE",
  "CLAUDE_CODE_API_BASE_URL",
  "CLAUDE_CODE_CUSTOM_OAUTH_URL",
  "CLAUDE_CODE_SESSION_ACCESS_TOKEN",
  "CLAUDE_CODE_TMPDIR",
  "CLAUDE_CODE_EFFORT_LEVEL",
  "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
  "CLAUDE_CODE_PROMPT_CACHE_TTL",
  "CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL",
  "CLAUDE_CODE_EXTRA_BODY",
  "CLAUDE_CODE_API_KEY_HELPER_TTL_MS",
  "ANTHROPIC_AWS_API_KEY",
  "ANTHROPIC_AWS_BASE_URL",
  "ANTHROPIC_AWS_WORKSPACE_ID",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_BEDROCK_BASE_URL",
  "ANTHROPIC_BEDROCK_MANTLE_BASE_URL",
  "ANTHROPIC_BEDROCK_REGION_PREFIX",
  "ANTHROPIC_BEDROCK_SERVICE_TIER",
  "ANTHROPIC_BETAS",
  "ANTHROPIC_CONFIG_DIR",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_CUSTOM_MODEL_OPTION",
  "ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION",
  "ANTHROPIC_CUSTOM_MODEL_OPTION_NAME",
  "ANTHROPIC_CUSTOM_MODEL_OPTION_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_NAME",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_DEFAULT_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME",
  "ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME",
  "ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_FOUNDRY_API_KEY",
  "ANTHROPIC_FOUNDRY_AUTH_TOKEN",
  "ANTHROPIC_FOUNDRY_BASE_URL",
  "ANTHROPIC_FOUNDRY_RESOURCE",
  "ANTHROPIC_GOOGLE_CLOUD_BASE_URL",
  "ANTHROPIC_GOOGLE_CLOUD_LOCATION",
  "ANTHROPIC_GOOGLE_CLOUD_PROJECT",
  "ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID",
  "ANTHROPIC_IDENTITY_TOKEN",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_PROFILE",
  "ANTHROPIC_SCOPE",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION",
  "ANTHROPIC_UNIX_SOCKET",
  "ANTHROPIC_VERTEX_BASE_URL",
  "ANTHROPIC_VERTEX_PROJECT_ID",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_COWORK_PLUGINS",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_GATEWAY",
  "CLAUDE_CODE_USE_MANTLE",
  "CLAUDE_CODE_USE_NATIVE_FILE_SEARCH",
  "CLAUDE_CODE_USE_POWERSHELL_TOOL",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USER_DIALOG_TIMEOUT_MS",
  "CLAUDE_CODE_USER_EMAIL",
  "CLOUD_ML_REGION",
  // Cloud sign-in left to a gateway or proxy.
  "CLAUDE_CODE_SKIP_ANTHROPIC_AWS_AUTH",
  "CLAUDE_CODE_SKIP_ANTHROPIC_GOOGLE_CLOUD_AUTH",
  "CLAUDE_CODE_SKIP_AWS_CRED_CACHE",
  "CLAUDE_CODE_SKIP_BEDROCK_AUTH",
  "CLAUDE_CODE_SKIP_FOUNDRY_AUTH",
  "CLAUDE_CODE_SKIP_MANTLE_AUTH",
  "CLAUDE_CODE_SKIP_VERTEX_AUTH",
  // A claude sign-in handed over in the environment.
  "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
  "CLAUDE_CODE_OAUTH_SCOPES",
  "CLAUDE_CODE_OAUTH_CLIENT_ID",
  "CLAUDE_CODE_ACCOUNT_UUID",
  "CLAUDE_CODE_ORGANIZATION_UUID",
  "CLAUDE_CODE_SUBSCRIPTION_TYPE",
  // Azure's default credential (claude on Foundry).
  "AZURE_CLIENT_ID",
  "AZURE_TENANT_ID",
  "AZURE_CLIENT_SECRET",
  "AZURE_CLIENT_CERTIFICATE_PATH",
  "AZURE_CLIENT_CERTIFICATE_PASSWORD",
  "AZURE_CLIENT_SEND_CERTIFICATE_CHAIN",
  "AZURE_FEDERATED_TOKEN_FILE",
  "AZURE_AUTHORITY_HOST",
  "AZURE_TOKEN_CREDENTIALS",
  "AZURE_USERNAME",
  "AZURE_PASSWORD",
  "AZURE_POD_IDENTITY_AUTHORITY_HOST",
  "IDENTITY_ENDPOINT",
  "IDENTITY_HEADER",
  "IDENTITY_SERVER_THUMBPRINT",
  "IMDS_ENDPOINT",
  "MSI_ENDPOINT",
  "MSI_SECRET",
  // Google's and AWS's own sign-in libraries.
  "CLOUDSDK_CONFIG",
  "CLOUDSDK_AUTH_ACCESS_TOKEN",
  "GCE_METADATA_HOST",
  "GCE_METADATA_IP",
  "METADATA_SERVER_DETECTION",
  "AWS_EC2_METADATA_DISABLED",
  "AWS_ROLE_SESSION_NAME",
  "AWS_MAX_ATTEMPTS",
  "AWS_LOGIN_CACHE_DIRECTORY",
];

const ALLOWED_NAMES = [...SYSTEM_NAMES, ...PROVIDER_NAMES].map((name) => name.toLowerCase());

/** The one allowed prefix family: Claude Code's Vertex per-model regions. */
const VERTEX_PREFIX = "vertex_region_claude_";

const NEVER = ["bash_env", "env", "operad_run", "operad_run_home"];

/** The server's own markers and the variables a shell loads on its own. */
function isPrivate(lower: string): boolean {
  return NEVER.includes(lower) || (lower.startsWith("operad_") && lower !== "operad_home");
}

function allowed(name: string): boolean {
  const lower = name.toLowerCase();
  if (isPrivate(lower)) return false;
  if (ALLOWED_NAMES.includes(lower)) return true;
  return lower.startsWith(VERTEX_PREFIX);
}

/**
 * The variables of `env` without any that names a provider or an account: on a
 * worker node claude signs in as the person signed in there, and by nothing else.
 */
export function withoutAccountNames(env: Readonly<Record<string, string>>): Record<string, string> {
  const names = new Set(PROVIDER_NAMES.map((name) => name.toLowerCase()));
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => {
      const lower = name.toLowerCase();
      return !names.has(lower) && !lower.startsWith(VERTEX_PREFIX);
    }),
  );
}

function quotedNames(value: unknown, found: Set<string>): void {
  if (typeof value === "string") {
    for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g)) {
      const name = match[1] ?? match[2];
      if (name !== undefined) found.add(name);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) quotedNames(item, found);
    return;
  }
  if (isRecord(value)) {
    for (const item of Object.values(value)) quotedNames(item, found);
  }
}

/** pi's own JSON comment and trailing-comma strip, leaving strings untouched. */
function stripJsonComments(input: string): string {
  return input
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, (match) => (match[0] === '"' ? match : ""))
    .replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (match, tail: string | undefined) =>
      tail ?? (match[0] === '"' ? match : ""),
    );
}

function stripBom(input: string): string {
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
}

/** Names interpolated from the pi models.json of this run, when one exists. */
function modelsEnvironmentNames(input: unknown): ReadonlySet<string> {
  const names = new Set<string>();
  if (!isRecord(input)) return names;
  const path = input["modelsPath"];
  if (typeof path !== "string" || path.length === 0) return names;
  try {
    const parsed: unknown = JSON.parse(stripJsonComments(stripBom(readFileSync(path, "utf8"))));
    quotedNames(parsed, names);
  } catch {
    // No models file, or one that cannot be read: no extra names.
  }
  return names;
}

/** Names the run's MCP servers ask for in `envVars`, in lower case. */
function serverEnvironmentNames(input: unknown): ReadonlySet<string> {
  const names = new Set<string>();
  if (!isRecord(input)) return names;
  const servers = input["mcpServers"];
  if (!Array.isArray(servers)) return names;
  for (const server of servers) {
    if (!isRecord(server) || !Array.isArray(server["envVars"])) continue;
    for (const name of server["envVars"]) {
      if (typeof name !== "string") continue;
      const lower = name.toLowerCase();
      if (!isPrivate(lower)) names.add(lower);
    }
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

function deleteName(env: Record<string, string>, name: string): void {
  const wanted = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === wanted) delete env[key];
  }
}

function setName(env: Record<string, string>, name: string, value: string): void {
  if (NEVER.includes(name.toLowerCase())) {
    deleteName(env, name);
    return;
  }
  deleteName(env, name);
  env[name] = value;
}

export function workerEnvironment(
  overrides?: Readonly<Record<string, string | undefined>>,
  input?: unknown,
): Record<string, string> {
  const env: Record<string, string> = {};
  const modelsNames = modelsEnvironmentNames(input);
  const serverNames = serverEnvironmentNames(input);
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (!allowed(name) && !modelsNames.has(name) && !serverNames.has(name.toLowerCase())) continue;
    env[name] = value;
  }
  for (const [name, value] of Object.entries(profileEnvironment(input))) {
    if (typeof value !== "string") continue;
    setName(env, name, value);
  }
  for (const [name, value] of Object.entries(overrides ?? {})) {
    if (value === undefined || NEVER.includes(name.toLowerCase())) {
      deleteName(env, name);
    } else {
      setName(env, name, value);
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
  const entries = new Map<string, readonly [string, string | undefined]>();
  for (const [name, value] of Object.entries(profileEnvironment(input))) {
    if (typeof value !== "string" || NEVER.includes(name.toLowerCase())) continue;
    entries.set(name.toLowerCase(), [name, value]);
  }
  for (const [name, value] of Object.entries(overrides ?? {})) {
    if (NEVER.includes(name.toLowerCase())) continue;
    entries.set(name.toLowerCase(), [name, value]);
  }
  return [...entries.values()];
}
