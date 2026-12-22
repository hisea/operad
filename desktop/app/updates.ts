// The app's own updates (../src/logic/update.ts) on nsh's updater. nsh checks
// the manifest's signature against `updater.publicKey` of nsh.json and a code
// package's against `updater.packages.roots`; a development run (`nsh run`,
// `nsh test`) never finds an update.
import { Application } from "nsh/desktop";
import { checkForPackage, checkForUpdate, downloadPackage, downloadUpdate, installAndRestart, installOnQuit, restartToPackage } from "nsh/updater";
import { UpdateChecker, type ReadyUpdate } from "../src/logic/update";
import { systemMenuClock } from "../src/logic/tray";

export function startUpdates(options: { readonly server: () => string | undefined; readonly ready: (update: ReadyUpdate) => void }): UpdateChecker {
  const checker = new UpdateChecker({
    updater: {
      checkForPackage: async (url) => await checkForPackage({ url }),
      downloadPackage: async () => await downloadPackage(),
      restartToPackage: async () => await restartToPackage(),
      checkForUpdate: async (url) => await checkForUpdate({ url }),
      downloadUpdate: async () => await downloadUpdate(),
      installOnQuit: async () => await installOnQuit(),
      installAndRestart: async () => await installAndRestart(),
      restartApp: () => Application.restart(),
    },
    server: options.server,
    clock: systemMenuClock,
    ready: options.ready,
    log: (line) => console.log(line),
  });
  checker.start();
  return checker;
}
