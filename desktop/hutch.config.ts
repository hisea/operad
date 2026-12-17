// @hutch cli=0.29.0 cottontail=0.7.3
// Hutch runs the app: it brings Electrobun (not an npm dependency) and its
// types under .hutch/devkit. `bun install` is the package manager here.
export default {
  packageManager: "bun",
  scripts: {
    start: "hutch electrobun prepare && bun x vite build && hutch electrobun dev",
    dev: "hutch electrobun prepare && bun x vite build && hutch electrobun dev --watch",
    build: "hutch electrobun prepare && bun x vite build && hutch electrobun build --env=stable",
    "build:canary": "hutch electrobun prepare && bun x vite build && hutch electrobun build --env=canary",
  },
  electrobun: {
    version: "2.0.6",
  },
};
