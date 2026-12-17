# desktop

The desktop app (React on Electrobun), rewritten for this repository's fixed
HTTP interface in step 7 of `docs/backlog/rewrite.md`. It must run on macOS and
Windows. It is copied from the old operad-desktop app where that was worth
keeping (the shell, the keychain, updates, the styles' tokens, their tests),
never imported. The old app is retired.

## Layout

| Path | What it is |
|---|---|
| `src/api/operad-api.ts` | the generated types and requests (`bun scripts/generate-api.ts` at the root); the only code that forms a request to the server |
| `src/bun/` | the shell, the Electrobun main process: the window, the tray, starting `operad serve`, pairing, updates |
| `src/shared/host.ts` | what the window and the shell say to each other |
| `src/shared/words.ts` | every word a person sees |
| `src/mainview/` | the window (React): one page per fixed resource and one chat page |
| `test/` | `bun:test`: `test/bun/` the shell, `test/view/` the window on happy-dom with a fake of the generated client |

Only `src/bun/index.ts`, `src/mainview/electrobun.ts` and `src/mainview/main.tsx`
import Electrobun; everything they call is a plain module with tests.

## How the window reaches the server

The window builds every request with the generated client. Its `fetch` hands
the request to the shell over Electrobun's RPC (the page is on another origin
than the server, which sends no CORS headers); the shell sends it to the server
in use with the token, so the token never reaches the window. The shell
sends only paths under `/v1/` on the server's own origin, and refuses any other. A chat's stream
comes back as `chunk` events and is read with the generated `readEvents`.

The window never asks the shell to open a URL. For the inbox's login link it
names the item; the shell reads that item from the server itself and opens
its link only if it is https (`src/bun/links.ts`). The tray does the same.

## The server and pairing

- **This computer**: the shell reads `serve.json` in the server's home
  (`OPERAD_HOME`, else `~/.operad-next`) and asks that address. When none
  answers it starts `operad serve` detached (it outlives the app), in the
  person's home folder (the repository's root when run from source), its output in
  the home's `desktop-serve.log`. `operad` is the command on the login shell's
  PATH, else this repository's `bin/operad.ts` when the app runs from source.
  The app's token is made with `operad serve token --client "operad desktop"`.
- **Another computer**: paste the link `operad pair` shows there
  (`operad://pair?url=…&token=…`), or its address and a token. The server must
  take the token before it is kept.

Tokens are kept where the old app kept them: the macOS login keychain, service
`io.operad.desktop`, account the server's address. An old app's entry for the
same address is read as this app's token; a token the server refuses is dropped
and pairing is shown. Windows has no `security` command; there the tokens are in
`%APPDATA%\operad-desktop\tokens.json`. That file's privacy relies only on the
ACL of the person's profile folder (the person, SYSTEM and the administrators):
Windows ignores the file's POSIX mode and the app sets no ACL of its own.
Elsewhere the file is 0600. The choice of server is in `desktop.json` in the
old app's settings folder (`~/Library/Application Support/operad-desktop/` on
macOS). The old app's files there (`settings.json`, `themes/` and `bin/`) are
left as they are: this app does not read or overwrite them. The old app is
retired.

## Run and check

```sh
bash scripts/verify-desktop.sh   # from the root: install, type check, bun test
cd desktop && hutch run start    # build the window with Vite and open the app
```

Electrobun comes from hutch (as in the old app), not from npm: `hutch electrobun
prepare` writes its SDK to `.hutch/devkit`, which `tsconfig.shell.json` and
`vite.config.ts` read. `tsconfig.json` checks everything else without it.

`src/api/operad-api.ts` is also compiled by the root `tsconfig.json`, because
the server's tests use the generated client.

## The menu bar

`src/bun/tray.ts` (a simpler CodexBar, owner 2026-12-16). The title says how
many things wait in the inbox and the share left in the tightest usage window
of all agents (`3 · 12%`). The menu lists the inbox, then one row per agent in
use from `GET /v1/settings/agents/usage`: a bar of its tightest window's share
left and when it resets, with a submenu of all its windows and when they were
last read. A stale or failed row stays, with a line saying why. No cost,
tokens, charts or past windows. It reads the inbox every 30 seconds and the
usage every 5 minutes on an injected clock, and both again when the icon is
clicked or the app is reopened. It is the native tray menu, not a window of its
own.

## The Terminal page

`src/mainview/pages/terminal.tsx`, on the server's `/v1/terminals` resources
(`src/connection/terminals.ts`): a terminal in a project's folder or the home
folder, running a command or the login shell, kept by the server while the app
is closed. The server serves terminals only to a request straight from its own
computer, so the page works only against this computer's server. It keeps at
most 8 terminals, starts each shell with a reduced environment (HOME, PATH,
SHELL, USER, LOGNAME, LANG, LC_*, TERM, TMPDIR), hangs up the terminals an app
started when that app's token is revoked, and drops an ended terminal once a
stream read its end (or an hour after it ended); the page then keeps the ended
terminal's screen until it is closed. The screen is
xterm.js (`src/mainview/xtermscreen.ts`, loaded when the page opens a
terminal); the page's tests pass a fake screen. Narrower than the old app's: no
groups, split panes, themes or WebGL, and the server keeps the last 256 KiB of
output instead of a headless screen.
