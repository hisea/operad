// The app's own updates (../src/logic/update.ts) on nsh's updater. nsh checks
// the manifest's signature against `updater.publicKey` of nsh.json and a code
// package's against `updater.packages.roots`; a development run (`nsh run`,
// `nsh test`) never finds an update. A release's nsh.json names the address it
// looks at (`scripts/desktop-package.ts`). nsh asks through the system's shared
// HTTP session, which would keep the cookies GitHub sets and send them back
// with the next look, so a release refuses cookies before it asks.
import { AppBundle } from "nsh-appicon";
import { Application } from "nsh/desktop";
import { checkForPackage, checkForUpdate, downloadPackage, downloadUpdate, installAndRestart, installOnQuit, restartToPackage } from "nsh/updater";
import { UpdateChecker, type ReadyUpdate } from "../src/logic/update";
import { systemMenuClock } from "../src/logic/tray";
import { RELEASE_BUILD } from "./releasebuild";

export function startUpdates(options: { readonly server: () => string | undefined; readonly ready: (update: ReadyUpdate) => void }): UpdateChecker {
  const checker = new UpdateChecker({
    updater: {
      checkForPackage: async (url) => await checkForPackage({ url }),
      downloadPackage: async () => await downloadPackage(),
      restartToPackage: async () => await restartToPackage(),
      checkForUpdate: async (url) => await checkForUpdate(url === undefined ? {} : { url }),
      downloadUpdate: async () => await downloadUpdate(),
      installOnQuit: async () => await installOnQuit(),
      installAndRestart: async () => await installAndRestart(),
      restartApp: () => Application.restart(),
    },
    from: RELEASE_BUILD ? { release: async () => await AppBundle.refuseCookies() } : { server: options.server },
    clock: systemMenuClock,
    ready: options.ready,
    log: (line) => console.log(line),
  });
  checker.start();
  return checker;
}
