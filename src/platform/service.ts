/**
 * The server as a service of the user's machine, so it outlives any app and
 * starts again when it dies: a launchd LaunchAgent (macOS), a systemd user
 * unit (Linux) or a Task Scheduler task at logon (Windows). Each runs
 * `operad serve` on one home and port. The files are written here as text; the
 * service manager is reached only through `ServiceHost`.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, posix, win32 } from "node:path";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { killProcessGroup, systemClock, type Clock } from "./process-group.ts";

export const DEFAULT_SERVICE_LABEL = "io.operad.server";

export interface ServiceSpecSettings {
  readonly home: string;
  readonly port: number;
}

/** The service of a home with this build's program and the environment it runs with. */
export function serviceSpecFor(
  settings: ServiceSpecSettings,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
  earlierLabel?: string,
): ServiceSpec {
  const script = join(import.meta.dir, "..", "..", "bin", "operad.ts");
  return {
    platform,
    label: env.OPERAD_SERVICE_LABEL ?? DEFAULT_SERVICE_LABEL,
    ...(env.OPERAD_SERVICE_LABEL === undefined && earlierLabel !== undefined ? { replaces: earlierLabel } : {}),
    program: [process.execPath, script],
    home: settings.home,
    port: settings.port,
    path: env.PATH ?? "",
    serviceDir: env.OPERAD_SERVICE_DIR,
  };
}

export interface ServiceSpec {
  readonly platform: NodeJS.Platform;
  /** The id that names the service in its manager. */
  readonly label: string;
  /** The program and its leading arguments, ending before `serve`. */
  readonly program: readonly string[];
  readonly home: string;
  readonly port: number;
  /** The PATH the server runs with: a service has no login shell, and agents are found on it. */
  readonly path: string;
  /** Where the service file goes; the platform's folder when unset. */
  readonly serviceDir?: string | undefined;
  /** The arguments after the program in place of `serve` on the home and port: a worker node's daemon. */
  readonly arguments?: readonly string[] | undefined;
  /** The service's log file on macOS; `serve.log` in the home when unset. */
  readonly logFile?: string | undefined;
  /** What the systemd unit says it is; the server's when unset. */
  readonly description?: string | undefined;
  /** The label this service had before: a service of that name is removed before this one is installed. */
  readonly replaces?: string | undefined;
  /** A unit this one's start stops first (systemd): for a service that moves itself. */
  readonly conflicts?: string | undefined;
}

/** What the service manager and the file system do for us; a test supplies a fake. */
export interface ServiceHost {
  readonly platform: NodeJS.Platform;
  readonly uid: number;
  readonly userHome: string;
  run(command: readonly string[], signal?: AbortSignal): Promise<{ readonly code: number; readonly out: string }>;
  /** Writes the file whole or not at all. */
  write(path: string, text: string, encoding: "utf8" | "utf16le"): void;
  /** The text of a file, undefined when it cannot be read as one. */
  read(path: string): string | undefined;
  /** The names in a folder, none when it is not there. */
  list(folder: string): readonly string[];
  /** Removes a file or a folder; nothing there is not an error. */
  remove(path: string): void;
  exists(path: string): boolean;
}

/** The service manager of this machine; `env`'s PATH, when given, is where its commands are found. */
export function realServiceHost(platform: NodeJS.Platform = process.platform, env?: Readonly<Record<string, string | undefined>>): ServiceHost {
  return {
    platform,
    uid: process.getuid?.() ?? 0,
    userHome: homedir(),
    async run(command, signal) {
      try {
        const [name = "", ...rest] = command;
        const program = env?.PATH === undefined ? name : (Bun.which(name, { PATH: env.PATH }) ?? name);
        const child = Bun.spawn({
          cmd: [program, ...rest],
          stdout: "pipe",
          stderr: "pipe",
          stdin: "ignore",
          ...(env === undefined ? {} : { env: { ...env } }),
          ...(signal === undefined ? {} : { signal }),
        });
        const [out, err, code] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        return { code, out: `${out}${err}` };
      } catch (error) {
        return { code: 127, out: error instanceof Error ? error.message : String(error) };
      }
    },
    write(path, text, encoding) {
      writeFileAtomicSync(path, encoding === "utf16le" ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]) : text);
    },
    read(path) {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    list(folder) {
      return existsSync(folder) ? readdirSync(folder) : [];
    },
    remove(path) {
      rmSync(path, { recursive: true, force: true });
    },
    exists: existsSync,
  };
}

/** The arguments after the program: `serve` on this home and port. */
export function serveArguments(spec: ServiceSpec): readonly string[] {
  if (spec.arguments !== undefined) return [...spec.program.slice(1), ...spec.arguments];
  return [...spec.program.slice(1), "serve", "--home", spec.home, "--port", String(spec.port)];
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** The PATH written into a service when none of the given folders is absolute. */
export const DEFAULT_SERVICE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/** Folders where agents and developer tools are usually installed. */
export function usualServiceFolders(home: string, platform: NodeJS.Platform): readonly string[] {
  if (platform === "win32") return [];
  return [
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/local/sbin",
    "/opt/local/bin",
    "/opt/local/sbin",
    "/home/linuxbrew/.linuxbrew/bin",
    "/home/linuxbrew/.linuxbrew/sbin",
    posix.join(home, ".local", "bin"),
    posix.join(home, ".bun", "bin"),
    posix.join(home, ".cargo", "bin"),
    posix.join(home, ".asdf", "shims"),
    posix.join(home, ".local", "share", "mise", "shims"),
    posix.join(home, ".local", "share", "pnpm"),
    posix.join(home, ".volta", "bin"),
    posix.join(home, ".deno", "bin"),
    posix.join(home, "bin"),
  ];
}

/** The usual folders that exist on this machine, in order. */
export function existingServiceFolders(
  home: string,
  platform: NodeJS.Platform,
  exists: (path: string) => boolean,
): readonly string[] {
  return usualServiceFolders(home, platform).filter((folder) => exists(folder));
}

/**
 * The PATH written into a service: absolute folders only, in order, without
 * duplicates. From a terminal the caller's PATH stays first; started by an app
 * the login shell's PATH comes first, so the app's short system PATH cannot
 * shadow Homebrew's git or an agent.
 */
export function servicePath(
  callerPath: string,
  shellPath: string,
  existingFolders: readonly string[],
  platform: NodeJS.Platform,
  fromTerminal: boolean,
): string {
  const windows = platform === "win32";
  const delimiter = windows ? ";" : ":";
  const isAbsolute = windows ? win32.isAbsolute : posix.isAbsolute;
  const shellHasFolders = shellPath.split(delimiter).some((entry) => isAbsolute(entry));
  const parts = fromTerminal
    ? [callerPath, shellPath, ...existingFolders]
    : shellHasFolders
      ? [shellPath, callerPath, ...existingFolders]
      : [...existingFolders, callerPath];
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const part of parts) {
    for (const entry of part.split(delimiter)) {
      if (!isAbsolute(entry) || seen.has(entry)) continue;
      seen.add(entry);
      kept.push(entry);
    }
  }
  return kept.length === 0 ? DEFAULT_SERVICE_PATH : kept.join(delimiter);
}

/** How long the login shell may take to report its PATH. */
export const LOGIN_SHELL_PATH_TIMEOUT_MS = 2_000;

/** The marks around the PATH in the login shell's answer. */
export const SHELL_PATH_BEGIN = "__OPERAD_PATH_BEGIN__";
export const SHELL_PATH_END = "__OPERAD_PATH_END__";

const SHELL_PATH_COMMAND = `printf '%s\\n' '${SHELL_PATH_BEGIN}'; printf '%s\\n' "$PATH"; printf '%s\\n' '${SHELL_PATH_END}'`;

/** How the login shell is started: csh and tcsh take login from a leading '-' in argv0, since -l must stand alone. */
export function loginShellStart(shell: string): { readonly argv0: string; readonly args: readonly string[] } {
  const name = basename(shell);
  if (name === "csh" || name === "tcsh") {
    return { argv0: `-${name}`, args: ["-ic", SHELL_PATH_COMMAND] };
  }
  return { argv0: shell, args: ["-ilc", SHELL_PATH_COMMAND] };
}

/** Only the PATH between the two marks is kept; whatever the shell printed first is ignored. */
function pathBetweenMarks(output: string): string | undefined {
  const start = output.indexOf(SHELL_PATH_BEGIN);
  if (start < 0) return undefined;
  const from = start + SHELL_PATH_BEGIN.length;
  const end = output.indexOf(SHELL_PATH_END, from);
  if (end < 0) return undefined;
  return output.slice(from, end).replace(/^\r?\n/, "").replace(/\r?\n$/, "");
}

/** The variables a login shell needs to find the person's startup files; nothing secret is kept. */
function shellQuestionEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const names = new Set([
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "SHELL",
    "PATH",
    "TMPDIR",
    "ZDOTDIR",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
  ]);
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (names.has(name) || name.startsWith("LC_")) kept[name] = value;
  }
  kept.HOME ??= homedir();
  kept.TERM = "dumb";
  return kept;
}

export interface LoginShellPathOptions {
  readonly platform?: NodeJS.Platform | undefined;
  readonly timeoutMs?: number | undefined;
  readonly clock?: Clock | undefined;
  readonly cwd?: string | undefined;
}

/**
 * Asks the person's login shell, interactively, for its PATH. Stdin is closed
 * so a shell that asks exits instead of waiting; at the limit its whole process
 * group is ended. A shell that is unset, does not start or fails, and any
 * answer without both marks, gives undefined.
 */
export async function loginShellPath(
  env: Readonly<Record<string, string | undefined>>,
  options: LoginShellPathOptions = {},
): Promise<string | undefined> {
  const platform = options.platform ?? process.platform;
  if (platform === "win32") return undefined;
  const shell = env.SHELL;
  if (shell === undefined || shell.trim() === "") return undefined;
  const clock = options.clock ?? systemClock;
  const timeoutMs = options.timeoutMs ?? LOGIN_SHELL_PATH_TIMEOUT_MS;
  return await new Promise<string | undefined>((resolve) => {
    let settled = false;
    let timedOut = false;
    let timer: unknown;
    let output = "";
    const finish = (value: string | undefined): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clock.clearTimeout(timer);
      resolve(value);
    };
    let child: ChildProcess;
    try {
      const start = loginShellStart(shell);
      child = spawn(shell, [...start.args], {
        argv0: start.argv0,
        cwd: options.cwd ?? homedir(),
        env: shellQuestionEnv(env),
        stdio: ["ignore", "pipe", "ignore"],
        detached: true,
      });
    } catch {
      resolve(undefined);
      return;
    }
    const stop = (): void => {
      if (child.pid === undefined || !killProcessGroup(child.pid, "SIGKILL")) {
        child.kill("SIGKILL");
      }
    };
    child.once("error", () => finish(undefined));
    const stdout = child.stdout;
    if (stdout === null) {
      stop();
      finish(undefined);
      return;
    }
    stdout.setEncoding("utf8");
    stdout.on("data", (chunk: string) => {
      if (!settled) output += chunk;
    });
    child.once("close", (code) => {
      finish(timedOut || code !== 0 ? undefined : pathBetweenMarks(output));
    });
    timer = clock.setTimeout(() => {
      timedOut = true;
      stop();
      stdout.destroy();
      finish(undefined);
    }, timeoutMs);
  });
}

export interface ServicePathForInstallOptions {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly exists: (path: string) => boolean;
  readonly fromTerminal: boolean;
  readonly timeoutMs?: number | undefined;
  readonly clock?: Clock | undefined;
}

/** The PATH for `serve install`: the login shell once, the caller's PATH, and the usual folders that exist. */
export async function servicePathForInstall(
  env: Readonly<Record<string, string | undefined>>,
  options: ServicePathForInstallOptions,
): Promise<string> {
  const shellPath = await loginShellPath(env, {
    platform: options.platform,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  return servicePath(
    env.PATH ?? "",
    shellPath ?? "",
    existingServiceFolders(options.home, options.platform, options.exists),
    options.platform,
    options.fromTerminal,
  );
}

export function launchAgentText(spec: ServiceSpec): string {
  const command = [spec.program[0] ?? "", ...serveArguments(spec)];
  const items = command.map((item) => `    <string>${escapeXml(item)}</string>`).join("\n");
  const log = escapeXml(spec.logFile ?? join(spec.home, "serve.log"));
  const path = escapeXml(servicePath(spec.path, "", [], spec.platform, true));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(spec.label)}</string>
  <key>ProgramArguments</key>
  <array>
${items}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${path}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${log}</string>
  <key>StandardErrorPath</key>
  <string>${log}</string>
</dict>
</plist>
`;
}

function systemdQuote(item: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(item) ? item : `"${item.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

export function systemdUnitText(spec: ServiceSpec): string {
  const command = [spec.program[0] ?? "", ...serveArguments(spec)].map(systemdQuote).join(" ");
  const path = servicePath(spec.path, "", [], spec.platform, true).replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const conflicts = spec.conflicts === undefined ? "" : `Conflicts=${unitName(spec.conflicts)}\nAfter=${unitName(spec.conflicts)}\n`;
  return `[Unit]
Description=${spec.description ?? "operad server"} (${spec.label})
${conflicts}
[Service]
ExecStart=${command}
Environment="PATH=${path}"
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
`;
}

/** The task: at logon, and again every five minutes if it is not running. */
export function taskXmlText(spec: ServiceSpec): string {
  const [program = "", ...rest] = [spec.program[0] ?? "", ...serveArguments(spec)];
  const args = rest.map((item) => (/[\s"]/.test(item) ? `"${item.replaceAll('"', '\\"')}"` : item)).join(" ");
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <URI>\\${escapeXml(spec.label)}</URI>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
    </LogonTrigger>
    <TimeTrigger>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
      <Repetition>
        <Interval>PT5M</Interval>
      </Repetition>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
    <StartWhenAvailable>true</StartWhenAvailable>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${escapeXml(program)}</Command>
      <Arguments>${escapeXml(args)}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

/** The unit's file name on Linux. */
export function unitName(label: string): string {
  return `${label}.service`;
}

/** Where the service file is, or undefined on Windows, whose task has no file of ours. */
export function serviceFilePath(spec: Pick<ServiceSpec, "platform" | "label" | "serviceDir">, userHome: string): string | undefined {
  if (spec.platform === "darwin") {
    return join(spec.serviceDir ?? join(userHome, "Library", "LaunchAgents"), `${spec.label}.plist`);
  }
  if (spec.platform === "linux") {
    return join(spec.serviceDir ?? join(userHome, ".config", "systemd", "user"), unitName(spec.label));
  }
  return undefined;
}

export interface ServiceStatus {
  readonly installed: boolean;
  readonly running: boolean;
}

export class ServiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServiceError";
  }
}

async function must(host: ServiceHost, command: readonly string[]): Promise<string> {
  const done = await host.run(command);
  if (done.code !== 0) throw new ServiceError(`${command.join(" ")} failed: ${done.out.trim()}`);
  return done.out;
}

function domain(host: ServiceHost): string {
  return `gui/${host.uid}`;
}

/** The spec of the service that is installed: the one under the earlier name while only that one is there. */
export function presentService(spec: ServiceSpec, host: ServiceHost): ServiceSpec {
  if (spec.replaces === undefined) return spec;
  const path = serviceFilePath(spec, host.userHome);
  const earlier = serviceFilePath({ ...spec, label: spec.replaces }, host.userHome);
  if (path === undefined || earlier === undefined || host.exists(path) || !host.exists(earlier)) return spec;
  return { ...spec, label: spec.replaces };
}

/**
 * Copies the files of the earlier unit's drop-in folder to the new one's. A
 * file the new folder already has with other text stays, and so does the
 * earlier folder: the answer is then the line that says so.
 */
export function copyDropIns(spec: ServiceSpec, host: ServiceHost): string | undefined {
  const unit = serviceFilePath(spec, host.userHome);
  if (spec.platform !== "linux" || unit === undefined || spec.replaces === undefined) return undefined;
  const from = join(dirname(unit), `${unitName(spec.replaces)}.d`);
  const kept: string[] = [];
  for (const name of host.list(from)) {
    const text = host.read(join(from, name));
    const target = join(`${unit}.d`, name);
    const there = host.read(target);
    if (text !== undefined && there === undefined) host.write(target, text, "utf8");
    else if (text === undefined || there !== text) kept.push(name);
  }
  if (kept.length === 0) return undefined;
  return `kept the folder ${from}: not the same in ${unit}.d: ${kept.join(", ")}`;
}

/**
 * Removes the service of the earlier name, so that two never run on one home.
 * Every step may run again, so a kill in the middle is put right by the next
 * run. On Linux its drop-in folder moves to the new name; the answer is the
 * line to show when that folder had to stay.
 */
export async function removeEarlierService(spec: ServiceSpec, host: ServiceHost): Promise<string | undefined> {
  const label = spec.replaces;
  if (label === undefined) return undefined;
  if (spec.platform === "win32") {
    if ((await host.run(["schtasks", "/Query", "/TN", label])).code !== 0) return undefined;
    await host.run(["schtasks", "/End", "/TN", label]);
    await must(host, ["schtasks", "/Delete", "/TN", label, "/F"]);
    return undefined;
  }
  const path = serviceFilePath({ ...spec, label }, host.userHome);
  if (path === undefined) return undefined;
  if (spec.platform === "darwin") {
    // A move the desktop app did not finish must not bring the service back.
    const unfinished = serviceFilePath(spec, host.userHome);
    if (unfinished !== undefined) host.remove(`${unfinished}.moving`);
    if (!host.exists(path)) return undefined;
    const name = `${domain(host)}/${label}`;
    const out = await host.run(["launchctl", "bootout", name]);
    // Booting out what is not loaded fails too: only one that is still loaded stops the move.
    if (out.code !== 0 && (await host.run(["launchctl", "print", name])).code === 0) {
      throw new ServiceError(`launchctl bootout ${name} failed: ${out.out.trim()}`);
    }
    host.remove(path);
    return undefined;
  }
  const dropIns = `${path}.d`;
  const installed = host.exists(path);
  const kept = copyDropIns(spec, host);
  if (installed) {
    await must(host, ["systemctl", "--user", "disable", "--now", unitName(label)]);
    host.remove(path);
  }
  const folder = host.exists(dropIns);
  if (folder && kept === undefined) host.remove(dropIns);
  if (installed || folder) await host.run(["systemctl", "--user", "daemon-reload"]);
  return kept;
}

/**
 * Writes the service and has the manager start it. Installing again replaces
 * it. The answer is what `removeEarlierService` has to say.
 */
export async function installService(spec: ServiceSpec, host: ServiceHost): Promise<string | undefined> {
  const kept = await removeEarlierService(spec, host);
  const path = serviceFilePath(spec, host.userHome);
  if (spec.platform === "darwin" && path !== undefined) {
    // An earlier load of the same label would make the bootstrap fail.
    await host.run(["launchctl", "bootout", `${domain(host)}/${spec.label}`]);
    host.write(path, launchAgentText(spec), "utf8");
    await must(host, ["launchctl", "bootstrap", domain(host), path]);
  } else if (spec.platform === "linux" && path !== undefined) {
    host.write(path, systemdUnitText(spec), "utf8");
    await must(host, ["systemctl", "--user", "daemon-reload"]);
    await must(host, ["systemctl", "--user", "enable", "--now", unitName(spec.label)]);
    await must(host, ["systemctl", "--user", "restart", unitName(spec.label)]);
  } else if (spec.platform === "win32") {
    const file = join(spec.home, `${spec.label}.task.xml`);
    host.write(file, taskXmlText(spec), "utf16le");
    try {
      await must(host, ["schtasks", "/Create", "/TN", spec.label, "/XML", file, "/F"]);
    } finally {
      host.remove(file);
    }
    await must(host, ["schtasks", "/Run", "/TN", spec.label]);
  } else {
    throw new ServiceError(`no service for ${spec.platform}`);
  }
  return kept;
}

/** Stops the service and removes it. Safe when it is not installed. */
export async function uninstallService(spec: ServiceSpec, host: ServiceHost): Promise<string | undefined> {
  const kept = await removeEarlierService(spec, host);
  const path = serviceFilePath(spec, host.userHome);
  if (spec.platform === "darwin" && path !== undefined) {
    await host.run(["launchctl", "bootout", `${domain(host)}/${spec.label}`]);
    host.remove(path);
  } else if (spec.platform === "linux" && path !== undefined) {
    await host.run(["systemctl", "--user", "disable", "--now", unitName(spec.label)]);
    host.remove(path);
    await host.run(["systemctl", "--user", "daemon-reload"]);
  } else if (spec.platform === "win32") {
    await host.run(["schtasks", "/End", "/TN", spec.label]);
    await host.run(["schtasks", "/Delete", "/TN", spec.label, "/F"]);
  }
  return kept;
}

export async function serviceStatus(spec: ServiceSpec, host: ServiceHost, signal?: AbortSignal): Promise<ServiceStatus> {
  const path = serviceFilePath(spec, host.userHome);
  if (spec.platform === "darwin" && path !== undefined) {
    const installed = host.exists(path);
    const shown = await host.run(["launchctl", "print", `${domain(host)}/${spec.label}`], signal);
    return { installed, running: shown.code === 0 && /\bpid = \d+/.test(shown.out) };
  }
  if (spec.platform === "linux" && path !== undefined) {
    const active = await host.run(["systemctl", "--user", "is-active", unitName(spec.label)], signal);
    return { installed: host.exists(path), running: active.code === 0 && active.out.trim() === "active" };
  }
  if (spec.platform === "win32") {
    const shown = await host.run(["schtasks", "/Query", "/TN", spec.label, "/FO", "LIST"], signal);
    return { installed: shown.code === 0, running: shown.code === 0 && /Status:\s+Running/i.test(shown.out) };
  }
  return { installed: false, running: false };
}

/** Stops the service for now; it starts again at the next logon or install. */
export async function stopService(spec: ServiceSpec, host: ServiceHost): Promise<void> {
  if (spec.platform === "darwin") {
    // `kill` would only make KeepAlive start it again; unloading keeps it down.
    await host.run(["launchctl", "bootout", `${domain(host)}/${spec.label}`]);
  } else if (spec.platform === "linux") {
    await must(host, ["systemctl", "--user", "stop", unitName(spec.label)]);
  } else if (spec.platform === "win32") {
    await must(host, ["schtasks", "/End", "/TN", spec.label]);
  }
}

/** Starts the installed service again, also after a stop. */
export async function restartService(spec: ServiceSpec, host: ServiceHost): Promise<void> {
  const path = serviceFilePath(spec, host.userHome);
  if (spec.platform === "darwin" && path !== undefined) {
    const loaded = await host.run(["launchctl", "print", `${domain(host)}/${spec.label}`]);
    if (loaded.code === 0) await must(host, ["launchctl", "kickstart", "-k", `${domain(host)}/${spec.label}`]);
    else await must(host, ["launchctl", "bootstrap", domain(host), path]);
  } else if (spec.platform === "linux") {
    await must(host, ["systemctl", "--user", "restart", unitName(spec.label)]);
  } else if (spec.platform === "win32") {
    await host.run(["schtasks", "/End", "/TN", spec.label]);
    await must(host, ["schtasks", "/Run", "/TN", spec.label]);
  }
}
