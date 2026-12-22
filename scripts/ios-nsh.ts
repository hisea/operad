// `nsh` for the phone app, with the app's alternate icons in the package:
//
//   cd ios/app && bun ../../scripts/ios-nsh.ts package --target ios --sign "<identity>" --profile <profile>
//
// nsh packs one icon and refuses `CFBundleIcons` in `ios.infoPlist`. It compiles that icon with `xcrun actool`, found
// on PATH, and signs afterwards, so this puts an `xcrun` of its own first on PATH: it adds the other looks to nsh's
// asset catalog, tells actool they are alternate icons (actool writes their Info.plist entries, which nsh merges) and
// passes every other call on. Nothing is changed after it is signed. A `package` then looks into the app it made and
// fails when an icon is missing, before anyone installs it.
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { ALTERNATE_APP_ICONS, alternateIconName, APP_ICONS } from "../desktop/src/logic/appicon.ts";

const XCRUN = "/usr/bin/xcrun";
const PICTURES = join(import.meta.dir, "..", "ios", "app", "icons");
/** Set for nsh: when the stand-in has added the icons, it writes the app they went into to this file. */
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
  if (changed !== undefined && code === 0 && added !== undefined) writeFileSync(added, resolve(changed[changed.indexOf("--compile") + 1] ?? ""));
  return code;
}

/** What a command prints; rejects when it fails. */
export type Output = (command: readonly string[]) => Promise<string>;

const output: Output = async (command) => {
  const child = Bun.spawn([...command], { stdout: "pipe", stderr: "inherit" });
  const text = await new Response(child.stdout).text();
  const code = await child.exited;
  if (code !== 0) throw new Error(`${command.join(" ")} failed (${code})`);
  return text;
};

interface Icons {
  readonly CFBundlePrimaryIcon?: { readonly CFBundleIconName?: string };
  readonly CFBundleAlternateIcons?: Readonly<Record<string, unknown>>;
}

/** What a packaged app lacks of the four icons, under the names the code asks the system for; empty when it has all. */
export async function missingIcons(app: string, read: Output = output): Promise<string[]> {
  const info = JSON.parse(await read(["plutil", "-convert", "json", "-o", "-", join(app, "Info.plist")])) as Record<string, Icons | undefined>;
  const catalog = JSON.parse(await read([XCRUN, "assetutil", "--info", join(app, "Assets.car")])) as { Name?: string }[];
  const pictures = new Set(catalog.map((entry) => entry.Name));
  const alternates = APP_ICONS.map(alternateIconName).filter((name) => name !== null);
  const missing: string[] = [];
  // iPhone and iPad have an entry of their own in Info.plist.
  for (const key of ["CFBundleIcons", "CFBundleIcons~ipad"]) {
    if (info[key]?.CFBundlePrimaryIcon?.CFBundleIconName !== "AppIcon") missing.push(`${key}: AppIcon`);
    for (const name of alternates) if (info[key]?.CFBundleAlternateIcons?.[name] === undefined) missing.push(`${key}: ${name}`);
  }
  for (const name of ["AppIcon", ...alternates]) if (!pictures.has(name)) missing.push(`Assets.car: ${name}`);
  return missing;
}

export interface NshOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly check?: (app: string) => Promise<readonly string[]>;
}

/** Why a package must not be installed: the icons never added, or missing from the app. Undefined when it is whole. */
async function incomplete(added: string, check: (app: string) => Promise<readonly string[]>): Promise<string | undefined> {
  // Not added at all: nsh changed how it compiles the icon.
  if (!existsSync(added)) return "the alternate app icons were not added to the package";
  try {
    const missing = await check(readFileSync(added, "utf8"));
    return missing.length === 0 ? undefined : `the package lacks ${missing.join(", ")}`;
  } catch (error) {
    return `the package's icons cannot be read (${error instanceof Error ? error.message : String(error)})`;
  }
}

/** Runs `nsh` with the stand-in first on PATH. A `package` without all four icons fails. */
export async function nsh(args: readonly string[], options: NshOptions = {}): Promise<number> {
  const env = options.env ?? process.env;
  const dir = mkdtempSync(join(tmpdir(), "operad-ios-nsh-"));
  try {
    const stand = join(dir, "xcrun");
    writeFileSync(stand, `#!/usr/bin/env bun\nimport { xcrun } from ${JSON.stringify(import.meta.path)};\nprocess.exit(await xcrun(process.argv.slice(2)));\n`);
    chmodSync(stand, 0o755);
    const added = join(dir, "added");
    const code = await run(["nsh", ...args], { ...env, PATH: `${dir}${delimiter}${env["PATH"] ?? ""}`, [ADDED_ENV]: added });
    if (code !== 0 || args[0] !== "package") return code;
    const why = await incomplete(added, options.check ?? missingIcons);
    if (why === undefined) return 0;
    console.error(`ios-nsh: ${why}; do not install it`);
    return 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) process.exit(await nsh(process.argv.slice(2)));
