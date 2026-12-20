/**
 * The server as a service of the user's machine, so it outlives any app and
 * starts again when it dies: a launchd LaunchAgent (macOS), a systemd user
 * unit (Linux) or a Task Scheduler task at logon (Windows). Each runs
 * `operad serve` on one home and port. The files are written here as text; the
 * service manager is reached only through `ServiceHost`.
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";

export const DEFAULT_SERVICE_LABEL = "io.operad.next";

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
}

/** What the service manager and the file system do for us; a test supplies a fake. */
export interface ServiceHost {
  readonly platform: NodeJS.Platform;
  readonly uid: number;
  readonly userHome: string;
  run(command: readonly string[]): Promise<{ readonly code: number; readonly out: string }>;
  write(path: string, text: string, encoding: "utf8" | "utf16le"): void;
  remove(path: string): void;
  exists(path: string): boolean;
}

/** The service manager of this machine; `env`'s PATH, when given, is where its commands are found. */
export function realServiceHost(platform: NodeJS.Platform = process.platform, env?: Readonly<Record<string, string | undefined>>): ServiceHost {
  return {
    platform,
    uid: process.getuid?.() ?? 0,
    userHome: homedir(),
    async run(command) {
      try {
        const [name = "", ...rest] = command;
        const program = env?.PATH === undefined ? name : (Bun.which(name, { PATH: env.PATH }) ?? name);
        const child = Bun.spawn({
          cmd: [program, ...rest],
          stdout: "pipe",
          stderr: "pipe",
          stdin: "ignore",
          ...(env === undefined ? {} : { env: { ...env } }),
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
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, encoding === "utf16le" ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]) : text);
    },
    remove(path) {
      rmSync(path, { force: true });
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

/** The PATH written into a service: absolute folders only, in order, without duplicates. */
export function servicePath(path: string, platform: NodeJS.Platform): string {
  const windows = platform === "win32";
  const delimiter = windows ? ";" : ":";
  const isAbsolute = windows ? win32.isAbsolute : posix.isAbsolute;
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const entry of path.split(delimiter)) {
    if (!isAbsolute(entry) || seen.has(entry)) continue;
    seen.add(entry);
    kept.push(entry);
  }
  return kept.length === 0 ? DEFAULT_SERVICE_PATH : kept.join(delimiter);
}

export function launchAgentText(spec: ServiceSpec): string {
  const command = [spec.program[0] ?? "", ...serveArguments(spec)];
  const items = command.map((item) => `    <string>${escapeXml(item)}</string>`).join("\n");
  const log = escapeXml(spec.logFile ?? join(spec.home, "serve.log"));
  const path = escapeXml(servicePath(spec.path, spec.platform));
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
  const path = servicePath(spec.path, spec.platform).replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return `[Unit]
Description=${spec.description ?? "operad server"} (${spec.label})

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

/** Writes the service and has the manager start it. Installing again replaces it. */
export async function installService(spec: ServiceSpec, host: ServiceHost): Promise<void> {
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
}

/** Stops the service and removes it. Safe when it is not installed. */
export async function uninstallService(spec: ServiceSpec, host: ServiceHost): Promise<void> {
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
}

export async function serviceStatus(spec: ServiceSpec, host: ServiceHost): Promise<ServiceStatus> {
  const path = serviceFilePath(spec, host.userHome);
  if (spec.platform === "darwin" && path !== undefined) {
    const installed = host.exists(path);
    const shown = await host.run(["launchctl", "print", `${domain(host)}/${spec.label}`]);
    return { installed, running: shown.code === 0 && /\bpid = \d+/.test(shown.out) };
  }
  if (spec.platform === "linux" && path !== undefined) {
    const active = await host.run(["systemctl", "--user", "is-active", unitName(spec.label)]);
    return { installed: host.exists(path), running: active.code === 0 && active.out.trim() === "active" };
  }
  if (spec.platform === "win32") {
    const shown = await host.run(["schtasks", "/Query", "/TN", spec.label, "/FO", "LIST"]);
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
