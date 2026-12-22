// `nsh` for the phone app, with the app's alternate icons in the package:
//
//   cd ios/app && bun ../../scripts/ios-nsh.ts package --target ios --sign "<identity>" --profile <profile>
//
// nsh packs one icon and refuses `CFBundleIcons` in `ios.infoPlist`. It compiles that icon with `xcrun actool`, found
// on PATH, and signs afterwards, so this puts an `xcrun` of its own first on PATH: it adds the other looks to nsh's
// asset catalog, tells actool they are alternate icons (actool writes their Info.plist entries, which nsh merges) and
// passes every other call on. Nothing is changed after it is signed.
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { ALTERNATE_APP_ICONS } from "../desktop/src/logic/appicon.ts";

const XCRUN = "/usr/bin/xcrun";
const PICTURES = join(import.meta.dir, "..", "ios", "app", "icons");
/** Set for nsh: the stand-in leaves this file when it has added the icons. */
export const ADDED_ENV = "OPERAD_IOS_ICONS_ADDED";

/** The catalog of one universal 1024 picture, as nsh writes its own. */
const CONTENTS = JSON.stringify({ images: [{ filename: "icon.png", idiom: "universal", platform: "ios", size: "1024x1024" }], info: { author: "nsh", version: 1 } });

/**
 * The arguments `xcrun` is called with, for the call that compiles an iOS app's icon: with the alternate looks' sets
 * written into its catalog and named to actool. Undefined for any other call.
 */
export function withAlternateIcons(args: readonly string[], pictures: string = PICTURES): string[] | undefined {
  const [tool, ...rest] = args;
  const catalog = rest.find((arg) => arg.endsWith(".xcassets"));
  const platform = rest[rest.indexOf("--platform") + 1];
  if (tool !== "actool" || catalog === undefined || !rest.includes("--app-icon") || (platform !== "iphoneos" && platform !== "iphonesimulator")) return undefined;
  for (const look of ALTERNATE_APP_ICONS) {
    const set = join(catalog, `${look}.appiconset`);
    mkdirSync(set, { recursive: true });
    copyFileSync(join(pictures, `${look}.png`), join(set, "icon.png"));
    writeFileSync(join(set, "Contents.json"), CONTENTS);
  }
  return [tool, ...ALTERNATE_APP_ICONS.flatMap((look) => ["--alternate-app-icon", look]), ...rest];
}

async function run(command: readonly string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  return Bun.spawn([...command], { env, stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;
}

/** The stand-in `xcrun`. */
export async function xcrun(args: readonly string[]): Promise<number> {
  const changed = withAlternateIcons(args);
  const code = await run([XCRUN, ...(changed ?? args)]);
  const added = process.env[ADDED_ENV];
  if (changed !== undefined && code === 0 && added !== undefined) writeFileSync(added, "");
  return code;
}

/** Runs `nsh` with the stand-in first on PATH. A `package` whose icons were not added fails: nsh changed how it works. */
async function nsh(args: readonly string[]): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), "operad-ios-nsh-"));
  try {
    const stand = join(dir, "xcrun");
    writeFileSync(stand, `#!/usr/bin/env bun\nimport { xcrun } from ${JSON.stringify(import.meta.path)};\nprocess.exit(await xcrun(process.argv.slice(2)));\n`);
    chmodSync(stand, 0o755);
    const added = join(dir, "added");
    const code = await run(["nsh", ...args], { ...process.env, PATH: `${dir}${delimiter}${process.env["PATH"] ?? ""}`, [ADDED_ENV]: added });
    if (code === 0 && args[0] === "package" && !existsSync(added)) {
      console.error("ios-nsh: the alternate app icons were not added to the package; do not install it");
      return 1;
    }
    return code;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) process.exit(await nsh(process.argv.slice(2)));
