// scripts/ios-nsh.ts: what it adds to the call that compiles the phone app's icon, what it looks for in a packaged app,
// and that a package without the icons fails.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { missingIcons, nsh, withAlternateIcons } from "../../scripts/ios-nsh.ts";

const made: string[] = [];
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "ios-nsh-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const compile = (catalog: string, platform: string): string[] => ["actool", "--compile", "out.app", "--platform", platform, "--app-icon", "AppIcon", catalog];

describe("the call that compiles the app's icon", () => {
  test("gets a set for each other look in its catalog, named to actool as alternate icons", () => {
    const catalog = join(folder(), "Assets.xcassets");
    mkdirSync(catalog);
    for (const platform of ["iphoneos", "iphonesimulator"]) {
      expect(withAlternateIcons(compile(catalog, platform))).toEqual([
        "actool",
        ...["--alternate-app-icon", "light", "--alternate-app-icon", "paper", "--alternate-app-icon", "paper-dark"],
        ...compile(catalog, platform).slice(1),
      ]);
    }
    for (const look of ["light", "paper", "paper-dark"]) {
      const picture = readFileSync(join(catalog, `${look}.appiconset`, "icon.png"));
      expect(picture.equals(readFileSync(join(import.meta.dir, "..", "..", "ios", "app", "icons", `${look}.png`)))).toBe(true);
      expect(readFileSync(join(catalog, `${look}.appiconset`, "Contents.json"), "utf8")).toContain('"icon.png"');
    }
    // The app's own icon is nsh's set, not one of these.
    expect(existsSync(join(catalog, "dark.appiconset"))).toBe(false);
  });

  test("every other call is left as it is", () => {
    const catalog = join(folder(), "Assets.xcassets");
    for (const args of [["--show-sdk-path"], ["simctl", "list"], compile(catalog, "macosx"), ["actool", "--version"]]) expect(withAlternateIcons(args)).toBeUndefined();
    expect(existsSync(catalog)).toBe(false);
  });
});

test("a package that nsh made without compiling the icon fails; another command does not", async () => {
  const bin = folder();
  writeFileSync(join(bin, "nsh"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(bin, "nsh"), 0o755);
  const run = async (command: string): Promise<{ code: number; said: string }> => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "..", "..", "scripts", "ios-nsh.ts"), command], {
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const said = await new Response(child.stderr).text();
    return { code: await child.exited, said };
  };
  const packaged = await run("package");
  expect(packaged.code).toBe(1);
  expect(packaged.said).toContain("do not install it");
  expect((await run("check")).code).toBe(0);
});

/** What plutil and assetutil print of an app that holds these alternate icons. */
function printed(inPlist: readonly string[], inCatalog: readonly string[]): (command: readonly string[]) => Promise<string> {
  const icons = { CFBundlePrimaryIcon: { CFBundleIconName: "AppIcon" }, CFBundleAlternateIcons: Object.fromEntries(inPlist.map((name) => [name, {}])) };
  return (command) =>
    Promise.resolve(JSON.stringify(command[0] === "plutil" ? { CFBundleIcons: icons, "CFBundleIcons~ipad": icons } : ["AppIcon", ...inCatalog].map((Name) => ({ Name }))));
}

test("a packaged app is whole only with every icon in Info.plist, for iPhone and iPad, and in the catalog", async () => {
  const all = ["light", "paper", "paper-dark"];
  expect(await missingIcons("x.app", printed(all, all))).toEqual([]);
  expect(await missingIcons("x.app", printed(["light", "paper-dark"], all))).toEqual(["CFBundleIcons: paper", "CFBundleIcons~ipad: paper"]);
  expect(await missingIcons("x.app", printed(all, ["light", "paper"]))).toEqual(["Assets.car: paper-dark"]);
});

test("a package looks into the app the icons went into, and fails when it lacks one or cannot be read", async () => {
  const bin = folder();
  writeFileSync(join(bin, "nsh"), '#!/bin/sh\nprintf /made/operad.app >"$OPERAD_IOS_ICONS_ADDED"\n');
  chmodSync(join(bin, "nsh"), 0o755);
  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}` };
  const looked: string[] = [];
  const run = (check: () => Promise<readonly string[]>): Promise<number> =>
    nsh(["package"], {
      env,
      check: (app) => {
        looked.push(app);
        return check();
      },
    });
  expect(await run(() => Promise.resolve([]))).toBe(0);
  expect(await run(() => Promise.resolve(["Assets.car: paper"]))).toBe(1);
  expect(await run(() => Promise.reject(new Error("no Info.plist")))).toBe(1);
  expect(looked).toEqual(["/made/operad.app", "/made/operad.app", "/made/operad.app"]);
});
