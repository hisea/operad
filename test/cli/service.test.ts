import { describe, expect, test } from "bun:test";
import {
  installService,
  launchAgentText,
  restartService,
  serviceFilePath,
  servicePath,
  serviceStatus,
  stopService,
  systemdUnitText,
  taskXmlText,
  uninstallService,
  type ServiceHost,
  type ServiceSpec,
} from "../../src/cli/service.ts";

function spec(platform: NodeJS.Platform, extra: Partial<ServiceSpec> = {}): ServiceSpec {
  return {
    platform,
    label: "io.operad.test",
    program: ["/usr/local/bin/bun", "/src/operad/bin/operad.ts"],
    home: "/home/me/.operad",
    port: 8766,
    path: "/usr/bin:/opt/bin",
    ...extra,
  };
}

/** A service manager that answers from a table of commands and keeps files in memory. */
function fakeHost(platform: NodeJS.Platform, answers: Record<string, { code: number; out: string }> = {}) {
  const files = new Map<string, string>();
  const commands: string[] = [];
  const host: ServiceHost = {
    platform,
    uid: 501,
    userHome: "/Users/me",
    run(command) {
      const line = command.join(" ");
      commands.push(line);
      const found = Object.entries(answers).find(([prefix]) => line.startsWith(prefix));
      return Promise.resolve(found?.[1] ?? { code: 0, out: "" });
    },
    write(path, text) {
      files.set(path, text);
    },
    read: (path) => files.get(path),
    list: () => [],
    remove(path) {
      files.delete(path);
    },
    exists: (path) => files.has(path),
  };
  return { host, files, commands };
}

describe("service files", () => {
  test("the LaunchAgent text", () => {
    expect(launchAgentText(spec("darwin"))).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>io.operad.test</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/bun</string>
    <string>/src/operad/bin/operad.ts</string>
    <string>serve</string>
    <string>--home</string>
    <string>/home/me/.operad</string>
    <string>--port</string>
    <string>8766</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/bin:/opt/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/home/me/.operad/serve.log</string>
  <key>StandardErrorPath</key>
  <string>/home/me/.operad/serve.log</string>
</dict>
</plist>
`);
  });

  test("the systemd unit text, quoting a path with a space", () => {
    expect(systemdUnitText(spec("linux", { home: "/home/me/my home" }))).toBe(`[Unit]
Description=operad server (io.operad.test)

[Service]
ExecStart=/usr/local/bin/bun /src/operad/bin/operad.ts serve --home "/home/me/my home" --port 8766
Environment="PATH=/usr/bin:/opt/bin"
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
`);
  });

  test("the Windows task starts at logon and again when it is not running", () => {
    const text = taskXmlText(spec("win32", { program: ["C:\\bun\\bun.exe", "C:\\op\\bin\\operad.ts"], home: "C:\\Users\\me\\op home" }));
    expect(text).toContain("<LogonTrigger>");
    expect(text).toContain("<Interval>PT5M</Interval>");
    expect(text).toContain("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>");
    expect(text).toContain("<Command>C:\\bun\\bun.exe</Command>");
    expect(text).toContain(`<Arguments>C:\\op\\bin\\operad.ts serve --home &quot;C:\\Users\\me\\op home&quot; --port 8766</Arguments>`);
  });

  test("each service file keeps only absolute PATH folders, in order, without duplicates", () => {
    const unix = "./bin::.:rel/path:/usr/bin:/opt/bin:/usr/bin:/opt/bin";
    expect(launchAgentText(spec("darwin", { path: unix }))).toContain(`  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/bin:/opt/bin</string>
  </dict>`);
    expect(systemdUnitText(spec("linux", { path: unix }))).toContain('Environment="PATH=/usr/bin:/opt/bin"');

    const windows = ["C:\\bin", "", ".", "rel\\bin", "C:\\bin", "D:\\tools", "C:\\bin"].join(";");
    expect(servicePath(windows, "", [], "win32", true)).toBe("C:\\bin;D:\\tools");
    // The Windows task carries no PATH.
    expect(taskXmlText(spec("win32", { path: windows }))).not.toContain("PATH");
  });

  test("a PATH with no absolute folder keeps the default system PATH", () => {
    expect(servicePath("./bin::.:rel/path", "", [], "linux", true)).toBe("/usr/bin:/bin:/usr/sbin:/sbin");
    expect(servicePath("", "", [], "win32", true)).toBe("/usr/bin:/bin:/usr/sbin:/sbin");
    expect(launchAgentText(spec("darwin", { path: "./bin" }))).toContain("<string>/usr/bin:/bin:/usr/sbin:/sbin</string>");
    expect(systemdUnitText(spec("linux", { path: "./bin" }))).toContain('Environment="PATH=/usr/bin:/bin:/usr/sbin:/sbin"');
  });

  test("the files are in the user's service folders", () => {
    expect(serviceFilePath(spec("darwin"), "/Users/me")).toBe("/Users/me/Library/LaunchAgents/io.operad.test.plist");
    expect(serviceFilePath(spec("linux"), "/home/me")).toBe("/home/me/.config/systemd/user/io.operad.test.service");
    expect(serviceFilePath(spec("darwin", { serviceDir: "/tmp/x" }), "/Users/me")).toBe("/tmp/x/io.operad.test.plist");
    expect(serviceFilePath(spec("win32"), "C:\\Users\\me")).toBeUndefined();
  });
});

describe("install and uninstall against a service manager", () => {
  test("macOS writes the agent and bootstraps it; uninstall boots it out and removes it", async () => {
    const { host, files, commands } = fakeHost("darwin");
    await installService(spec("darwin"), host);
    const path = "/Users/me/Library/LaunchAgents/io.operad.test.plist";
    expect(files.get(path)).toBe(launchAgentText(spec("darwin")));
    expect(commands).toEqual([
      "launchctl bootout gui/501/io.operad.test",
      `launchctl bootstrap gui/501 ${path}`,
    ]);
    commands.length = 0;
    await uninstallService(spec("darwin"), host);
    expect(commands).toEqual(["launchctl bootout gui/501/io.operad.test"]);
    expect(files.size).toBe(0);
  });

  test("Linux writes the unit, enables it and starts it", async () => {
    const { host, files, commands } = fakeHost("linux");
    await installService(spec("linux"), host);
    expect([...files.keys()]).toEqual(["/Users/me/.config/systemd/user/io.operad.test.service"]);
    expect(commands).toEqual([
      "systemctl --user daemon-reload",
      "systemctl --user enable --now io.operad.test.service",
      "systemctl --user restart io.operad.test.service",
    ]);
    commands.length = 0;
    await uninstallService(spec("linux"), host);
    expect(commands).toEqual([
      "systemctl --user disable --now io.operad.test.service",
      "systemctl --user daemon-reload",
    ]);
    expect(files.size).toBe(0);
  });

  test("Windows creates the task from a file it then removes, and runs it", async () => {
    const { host, files, commands } = fakeHost("win32");
    await installService(spec("win32", { home: "C:\\op" }), host);
    expect(commands[0]).toMatch(/^schtasks \/Create \/TN io\.operad\.test \/XML .*io\.operad\.test\.task\.xml \/F$/);
    expect(commands[1]).toBe("schtasks /Run /TN io.operad.test");
    expect(files.size).toBe(0);
    commands.length = 0;
    await uninstallService(spec("win32"), host);
    expect(commands).toEqual(["schtasks /End /TN io.operad.test", "schtasks /Delete /TN io.operad.test /F"]);
  });

  test("a manager that refuses fails the install with its words", async () => {
    const { host } = fakeHost("linux", { "systemctl --user enable": { code: 1, out: "no bus" } });
    await expect(installService(spec("linux"), host)).rejects.toThrow("no bus");
  });

  test("status reads installed and running from the manager", async () => {
    const mac = fakeHost("darwin", { "launchctl print": { code: 0, out: "state = running\n\tpid = 4242\n" } });
    expect(await serviceStatus(spec("darwin"), mac.host)).toEqual({ installed: false, running: true });
    await installService(spec("darwin"), mac.host);
    expect(await serviceStatus(spec("darwin"), mac.host)).toEqual({ installed: true, running: true });

    const loadedOnly = fakeHost("darwin", { "launchctl print": { code: 0, out: "state = waiting\n" } });
    await installService(spec("darwin"), loadedOnly.host);
    expect((await serviceStatus(spec("darwin"), loadedOnly.host)).running).toBe(false);

    const linux = fakeHost("linux", { "systemctl --user is-active": { code: 3, out: "inactive\n" } });
    expect(await serviceStatus(spec("linux"), linux.host)).toEqual({ installed: false, running: false });

    const win = fakeHost("win32", { "schtasks /Query": { code: 0, out: "Status:   Running\n" } });
    expect(await serviceStatus(spec("win32"), win.host)).toEqual({ installed: true, running: true });
    const none = fakeHost("win32", { "schtasks /Query": { code: 1, out: "not found" } });
    expect(await serviceStatus(spec("win32"), none.host)).toEqual({ installed: false, running: false });
  });

  test("stop and restart go through the manager; on macOS a stop unloads so KeepAlive does not restart", async () => {
    const mac = fakeHost("darwin", { "launchctl print": { code: 113, out: "not loaded" } });
    await stopService(spec("darwin"), mac.host);
    expect(mac.commands).toEqual(["launchctl bootout gui/501/io.operad.test"]);
    mac.commands.length = 0;
    await restartService(spec("darwin"), mac.host);
    expect(mac.commands).toEqual([
      "launchctl print gui/501/io.operad.test",
      "launchctl bootstrap gui/501 /Users/me/Library/LaunchAgents/io.operad.test.plist",
    ]);

    const loaded = fakeHost("darwin");
    await restartService(spec("darwin"), loaded.host);
    expect(loaded.commands).toEqual([
      "launchctl print gui/501/io.operad.test",
      "launchctl kickstart -k gui/501/io.operad.test",
    ]);

    const linux = fakeHost("linux");
    await stopService(spec("linux"), linux.host);
    await restartService(spec("linux"), linux.host);
    expect(linux.commands).toEqual([
      "systemctl --user stop io.operad.test.service",
      "systemctl --user restart io.operad.test.service",
    ]);
  });
});
