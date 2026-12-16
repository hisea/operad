/**
 * The environment a worker child gets: an explicit allowlist of what agents
 * need to start and sign in, the profile's own variables, and the adapter's
 * configured overrides. Variables a shell or runtime would load on its own
 * (BASH_ENV, ENV) and the server's private markers are never included.
 */

import { isRecord } from "../../platform/support.ts";

const BASE_NAMES = new Set([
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
  "SYSTEMROOT",
  "windir",
  "WINDIR",
  "SystemDrive",
  "ComSpec",
  "COMSPEC",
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
]);

const PREFIXES = [
  "CLAUDE_",
  "ANTHROPIC_",
  "PI_",
  "OPENAI_",
  "CODEX_",
  "GEMINI_",
  "GOOGLE_",
  "GROQ_",
  "OPENROUTER_",
  "DEEPSEEK_",
  "MISTRAL_",
  "XAI_",
  "AZURE_",
  "AWS_",
  "OPENCODE_",
  "OLLAMA_",
  "LC_",
  "BUN_",
  "GIT_",
  "XDG_",
];

const NEVER = new Set(["BASH_ENV", "ENV", "OPERAD_RUN", "OPERAD_RUN_HOME"]);

function allowed(name: string): boolean {
  if (NEVER.has(name)) return false;
  if (BASE_NAMES.has(name)) return true;
  return PREFIXES.some((prefix) => name.startsWith(prefix));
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
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined || !allowed(name)) continue;
    env[name] = value;
  }
  for (const [name, value] of Object.entries(profileEnvironment(input))) {
    if (typeof value !== "string" || NEVER.has(name)) continue;
    env[name] = value;
  }
  for (const [name, value] of Object.entries(overrides ?? {})) {
    if (value === undefined || NEVER.has(name)) {
      delete env[name];
    } else {
      env[name] = value;
    }
  }
  for (const name of NEVER) delete env[name];
  return env;
}
