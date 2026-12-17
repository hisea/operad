import type { ElectrobunConfig } from "electrobun";

// The old operad-desktop app's identity; the old app is retired.
export default {
  app: {
    name: "operad",
    identifier: "io.operad.desktop",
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
