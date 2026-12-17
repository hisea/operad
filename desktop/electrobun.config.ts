import type { ElectrobunConfig } from "electrobun";

// The same shape as the old operad-desktop app's config. The identifier is not
// the old app's (`io.operad.desktop`): both apps run side by side until the
// switch, each with its own server.
export default {
  app: {
    name: "operad next",
    identifier: "io.operad.next.desktop",
    version: "0.7.0",
  },
  build: {
    mainProcess: "bun",
    bun: {
      entrypoint: "src/bun/index.ts",
    },
    // Vite builds to dist/, copied from there.
    copy: {
      "dist/index.html": "views/mainview/index.html",
      "dist/assets": "views/mainview/assets",
      "src/bun/trayTemplate.png": "views/trayTemplate.png",
    },
    watchIgnore: ["dist/**"],
    mac: {
      bundleCEF: false,
      codesign: true,
      notarize: false,
      icons: "assets/icon/operad.iconset",
    },
    linux: {
      bundleCEF: false,
    },
    win: {
      bundleCEF: false,
    },
  },
  release: {
    // The newest non-prerelease GitHub Release carries the update files.
    baseUrl: "https://github.com/operad-io/operad/releases/latest/download",
  },
} satisfies ElectrobunConfig;
