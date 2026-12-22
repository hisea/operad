// The phone app packaged for the simulator holds all four icons under the names the code asks the system for.
// scripts/verify-ios-nsh.sh packages it (bun scripts/ios-nsh.ts package --target ios-simulator) and runs this by its
// path; it is not part of the server's suite, which builds no app.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { alternateIconName, APP_ICONS } from "../../desktop/src/logic/appicon.ts";

const APP = join(import.meta.dir, "..", "..", "ios", "app", ".nsh", "out", "operad.app");

async function output(command: readonly string[]): Promise<string> {
  const child = Bun.spawn([...command], { stdout: "pipe", stderr: "pipe" });
  const text = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  return text;
}

interface Icons {
  readonly CFBundlePrimaryIcon: { readonly CFBundleIconName: string };
  readonly CFBundleAlternateIcons?: Readonly<Record<string, unknown>>;
}

test("the packaged app holds the dark icon as its own and the three other looks as alternate icons, under signature", async () => {
  const info = JSON.parse(await output(["plutil", "-convert", "json", "-o", "-", join(APP, "Info.plist")])) as Record<string, Icons | undefined>;
  const alternates = APP_ICONS.map(alternateIconName).filter((name) => name !== null);
  expect(alternates).toHaveLength(3);
  for (const key of ["CFBundleIcons", "CFBundleIcons~ipad"]) {
    expect(info[key]?.CFBundlePrimaryIcon.CFBundleIconName).toBe("AppIcon");
    expect(Object.keys(info[key]?.CFBundleAlternateIcons ?? {}).sort()).toEqual([...alternates].sort());
  }
  const catalog = JSON.parse(await output(["xcrun", "assetutil", "--info", join(APP, "Assets.car")])) as { Name?: string }[];
  expect([...new Set(catalog.flatMap((entry) => (entry.Name === undefined ? [] : [entry.Name])))].sort()).toEqual(["AppIcon", ...alternates].sort());
  // Added before nsh signed: the signature covers what is there now.
  await output(["codesign", "--verify", "--strict", APP]);
});
