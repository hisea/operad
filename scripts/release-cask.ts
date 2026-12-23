/**
 * The Homebrew recipe of a release, `Casks/operad.rb` of `hisea/homebrew-tap`,
 * as text (`scripts/release.ts` writes it).
 */

import { DEFAULT_SERVICE_LABEL } from "../src/cli/service.ts";

export const RELEASE_REPOSITORY = "hisea/operad";
export const TAP_REPOSITORY = "hisea/homebrew-tap";
export const APP_ID = "io.operad.desktop";

/** The image's name; `#{version}` in the recipe stands where `version` is here. */
export function imageName(version: string): string {
  return `operad-${version}-arm64.dmg`;
}

/** Where the files of a release are, under its own tag: a newer release does not move them. */
export function releaseUrl(version: string): string {
  return `https://github.com/${RELEASE_REPOSITORY}/releases/download/v${version}`;
}

export function downloadUrl(version: string): string {
  return `${releaseUrl(version)}/${imageName(version)}`;
}

/** The files of the newest release that is no draft and no pre-release. */
export const LATEST_URL = `https://github.com/${RELEASE_REPOSITORY}/releases/latest/download`;

/** Where a release build of the app looks for a newer one. */
export const RELEASE_FEED_URL = `${LATEST_URL}/latest.json`;

/** The update's archive, under the name `nsh package` gives it and `nsh update-manifest` reads. */
export function archiveName(version: string): string {
  return `operad-${version}-macos-aarch64.tar.gz`;
}

/** The names Homebrew gives the macOS versions, by major version. */
const MACOS_NAMES: Readonly<Record<number, string>> = {
  11: "big_sur",
  12: "monterey",
  13: "ventura",
  14: "sonoma",
  15: "sequoia",
  26: "tahoe",
};

/** Homebrew's name for the lowest macOS `version` ("14.0"); a version it cannot say is refused. */
export function macosName(version: string): string {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const name = MACOS_NAMES[major];
  if (name === undefined || minor !== 0) throw new Error(`the recipe cannot say "macOS ${version} or newer"`);
  return name;
}

/**
 * What `brew uninstall` runs. Homebrew runs a cask's `uninstall` steps at an
 * upgrade and a reinstall too and tells them nothing of which it is, so this
 * looks at the command of the brew that started it and does nothing but for an
 * uninstall: the service stays through an upgrade, and the newer app gives it
 * the newer server at its next start. A service that runs from anywhere but the
 * app's copies (a source checkout) is left alone.
 */
export function uninstallScript(label: string = DEFAULT_SERVICE_LABEL): string {
  return [
    'case "$(/bin/ps -ww -o command= -p "$PPID")" in *"/brew.rb uninstall "*) ;; *) exit 0 ;; esac',
    `plist="$HOME/Library/LaunchAgents/${label}.plist"`,
    `grep -qF "/Library/Application Support/${APP_ID}/server/" "$plist" 2>/dev/null || exit 0`,
    `launchctl bootout "gui/$(id -u)/${label}" 2>/dev/null`,
    'rm -f "$plist"',
  ].join("\n");
}

/**
 * The folder of the app's settings and themes (`desktop/src/logic/settings.ts`).
 * The old operad-desktop app kept its files there too, so only what this app
 * writes is removed, and the folder itself only when that leaves it empty.
 */
const SETTINGS_FOLDER = "~/Library/Application Support/operad-desktop";

/** What `--zap` removes besides: the app's own files, the server copies among them. Never `~/.operad`. */
export const ZAP_PATHS: readonly string[] = [
  `~/Library/Application Support/${APP_ID}`,
  `${SETTINGS_FOLDER}/desktop.json`,
  `${SETTINGS_FOLDER}/themes`,
  `~/Library/Caches/${APP_ID}`,
  "~/Library/Caches/nsh-app-operad-desktop-native-macos-host",
  `~/Library/HTTPStorages/${APP_ID}`,
  `~/Library/Preferences/${APP_ID}.plist`,
  `~/Library/Saved Application State/${APP_ID}.savedState`,
  `~/Library/WebKit/${APP_ID}`,
];

export interface Recipe {
  readonly version: string;
  readonly sha256: string;
  /** Homebrew's name of the lowest macOS, as `macosName` gives it. */
  readonly macos: string;
}

export function caskText({ version, sha256, macos }: Recipe): string {
  const script = uninstallScript()
    .split("\n")
    .map((line) => `                ${line}`)
    .join("\n");
  return `cask "operad" do
  version "${version}"
  sha256 "${sha256}"

  url "${downloadUrl("#{version}")}",
      verified: "github.com/${RELEASE_REPOSITORY}/"
  name "operad"
  desc "Bots and coding agents, from your desktop and your phone"
  homepage "https://operad.io/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on arch: :arm64
  depends_on macos: :${macos}

  app "operad.app"
  binary "#{appdir}/operad.app/Contents/Resources/bin/operad"

  uninstall quit:   "${APP_ID}",
            script: {
              executable: "/bin/sh",
              args:       ["-c", <<~SH],
${script}
              SH
            }

  zap trash: [
${ZAP_PATHS.map((path) => `        "${path}",`).join("\n")}
      ],
      rmdir: "${SETTINGS_FOLDER}"

  caveats <<~EOS
    operad keeps your bots, tasks and settings in ~/.operad. Uninstalling,
    also with --zap, leaves that folder in place.
  EOS
end
`;
}
