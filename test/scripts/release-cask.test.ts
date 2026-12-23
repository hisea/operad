// The brew recipe of a release (scripts/release-cask.ts): its text, and what
// its uninstall script does, run for real with a stand-in for brew and launchctl.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { caskText, macosName, uninstallScript, ZAP_PATHS } from "../../scripts/release-cask.ts";
import { DEFAULT_SERVICE_LABEL } from "../../src/cli/service.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const HASH = "0123456789abcdef".repeat(4);
const cask = caskText({ version: "0.7.1432", sha256: HASH, macos: "sonoma" });

test.each([
  'cask "operad" do',
  '  version "0.7.1432"',
  `  sha256 "${HASH}"`,
  '  url "https://github.com/hisea/operad/releases/download/v#{version}/operad-#{version}-arm64.dmg",',
  '      verified: "github.com/hisea/operad/"',
  '  name "operad"',
  '  desc "Bots and coding agents, from your desktop and your phone"',
  '  homepage "https://operad.io/"',
  "    strategy :github_latest",
  // The app updates itself, so `brew upgrade` leaves it alone.
  "  auto_updates true",
  "  depends_on arch: :arm64",
  "  depends_on macos: :sonoma",
  '  app "operad.app"',
  '  binary "#{appdir}/operad.app/Contents/Resources/bin/operad"',
  '  uninstall quit:   "io.operad.desktop",',
  "  caveats <<~EOS",
  "    operad keeps your bots, tasks and settings in ~/.operad. Uninstalling,",
])("the recipe has the line %j", (line) => {
  expect(cask.split("\n")).toContain(line);
});

test("zap removes the app's caches, preferences and server copies, and never the person's data", () => {
  for (const path of ["~/Library/Application Support/io.operad.desktop", "~/Library/Caches/io.operad.desktop", "~/Library/Preferences/io.operad.desktop.plist"]) {
    expect(ZAP_PATHS).toContain(path);
    expect(cask).toContain(`    "${path}",`);
  }
  expect(ZAP_PATHS.filter((path) => path.includes(".operad") && !path.includes("io.operad"))).toEqual([]);
});

test("zap removes the settings and themes where the app keeps them, and their folder only when empty", () => {
  // The folder of desktop/src/logic/settings.ts (`settingsFolderOf`), which this project cannot import.
  const folder = "~/Library/Application Support/operad-desktop";
  expect(ZAP_PATHS).toContain(`${folder}/desktop.json`);
  expect(ZAP_PATHS).toContain(`${folder}/themes`);
  // The old operad-desktop app's files are in that folder too.
  expect(ZAP_PATHS).not.toContain(folder);
  expect(cask).toContain(`      rmdir: "${folder}"\n`);
});

test.each([
  ["14.0", "sonoma"],
  ["15.0", "sequoia"],
  ["26.0", "tahoe"],
])("macOS %s is %s to brew", (version, name) => {
  expect(macosName(version)).toBe(name);
});

test.each(["14.4", "16.0"])("a lowest macOS brew cannot say (%s) is refused", (version) => {
  expect(() => macosName(version)).toThrow(version);
});

describe("the uninstall script", () => {
  const APP_COPY = "<string>/Users/x/Library/Application Support/io.operad.desktop/server/0.7.2/bun</string>";

  /** Runs the script as a `brew <command>` would, and says what became of the service. */
  async function afterBrew(command: string, service: string): Promise<{ readonly kept: boolean; readonly asked: string }> {
    const home = await tempRoot();
    const plist = join(home, "Library/LaunchAgents", `${DEFAULT_SERVICE_LABEL}.plist`);
    mkdirSync(dirname(plist), { recursive: true });
    writeFileSync(plist, service);
    const bin = join(home, "bin");
    mkdirSync(bin);
    const asked = join(home, "launchctl.log");
    writeFileSync(join(bin, "launchctl"), `#!/bin/sh\necho "$@" >> '${asked}'\n`);
    chmodSync(join(bin, "launchctl"), 0o755);
    // brew.rb: what starts the script, with brew's command on its own command line.
    // Its path is past the 80 columns a `ps` may cut a line at, before the command.
    const brew = join(home, "Homebrew".repeat(10), "brew.rb");
    mkdirSync(dirname(brew));
    writeFileSync(brew, '/bin/sh -c "$SCRIPT"\nexit $?\n');
    const done = Bun.spawnSync({
      cmd: ["/bin/sh", brew, command, "--cask", "operad"],
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, SCRIPT: uninstallScript() },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(done.stderr.toString()).toBe("");
    expect(done.exitCode).toBe(0);
    return { kept: existsSync(plist), asked: existsSync(asked) ? readFileSync(asked, "utf8") : "" };
  }

  test("an uninstall stops and removes the service the app installed", async () => {
    const result = await afterBrew("uninstall", APP_COPY);
    expect(result.kept).toBe(false);
    expect(result.asked).toBe(`bootout gui/${process.getuid?.() ?? 0}/${DEFAULT_SERVICE_LABEL}\n`);
  });

  test.each(["upgrade", "reinstall", "install"])("a brew %s leaves the service as it is", async (command) => {
    expect(await afterBrew(command, APP_COPY)).toEqual({ kept: true, asked: "" });
  });

  test("an uninstall leaves a service that runs from a source checkout", async () => {
    expect(await afterBrew("uninstall", "<string>/somewhere/operad/bin/operad.ts</string>")).toEqual({ kept: true, asked: "" });
  });
});
