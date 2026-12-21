// The PATH `operad` runs with in a packaged app (../src/logic/launchpath.ts).
// scripts/desktop-package.ts writes this file in the copy it packages; a run
// from source has none and runs `operad` on the host's PATH.
export const LAUNCH_PATH: string | undefined = undefined;
