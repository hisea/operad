# desktop

The desktop app (Electrobun + React), rewritten for this repository's fixed
HTTP interface in step 7 of `docs/backlog/rewrite.md`. It has its own
`package.json` (an Electrobun app) and must run on macOS and Windows. Nothing
here yet.

`src/api/operad-api.ts` is generated from `src/connection/api.json` and is compiled by the root `tsconfig.json` for now; the desktop task moves its compilation into `desktop/`'s own tsconfig and removes `desktop/src/api` from the root include.
