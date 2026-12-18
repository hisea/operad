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
| `src/logic/` | the logic both apps share, free of Bun, Electrobun and nsh: the words (`words.ts`), pairing, the request guard (`request.ts`), this computer's server (`service.ts`), the Native Shell app's connection (`session.ts`), settings, task controls, the chat's state and page, the tray's lines, the Terminal page's state |
| `app/` | the Native Shell app (nsh 0.10, `io.operad.desktop`, "operad"): the fixed pages, the chat page and the tray; `App.test.tsx` runs headless with `nsh test` |
| `chat-check/` | the chat page alone on a fake of the generated client, for `nsh test` |
| `native/nsh-mermaid/` | the nsh module (Rust) that draws mermaid diagrams as SVG |
| `native/nsh-keychain/` | the nsh module (Rust) that keeps secrets in the system keychain |
| `src/bun/` | the shell, the Electrobun main process: the window, the tray, starting `operad serve`, pairing, updates (to be removed) |
| `src/mainview/` | the Electrobun window (React): one page per fixed resource and one chat page (to be removed) |
| `test/` | `bun:test`: `test/logic/` the shared logic, `test/bun/` the shell, `test/view/` the window on happy-dom with a fake of the generated client |

Only `src/bun/index.ts`, `src/mainview/electrobun.ts` and `src/mainview/main.tsx`
import Electrobun; everything they call is a plain module with tests.

## The Native Shell app

`app/` replaces the Electrobun app (owner, 2026-12-17); both live here until a
later task removes the Electrobun code. It keeps the identity
`io.operad.desktop`, the name "operad" and the old app's settings folder
(`desktop.json`, which also notes `askedService` once the person was asked).

- **The server.** The app never starts `operad serve`. When no server answers
  on this computer (`serve.json` in `OPERAD_HOME`, else `~/.operad-next`), it
  asks once and registers the server as the person's service with
  `operad serve install`, then waits for it to answer, and makes its token
  with `operad serve token --client "operad desktop"`. Until operad is packaged
  into the app, it runs `operad` from PATH, in the home folder
  (`app/operad.ts`). nsh looks the name up in PATH's absolute folders only, in
  order, passing over empty and relative entries; `operad-path-check/` checks
  that for real. When none of them has `operad` the app says so. nsh 0.10
  gives a child no environment of its own, so `operad` itself runs with the
  host's PATH as it is, relative entries included. A person who said no
  pairs, or presses This computer on the server page.
- **Pairing.** By the pasted link or an address and a token. The token is kept
  in the keychain through `nsh-keychain` (service `io.operad.desktop`, account
  the server's address), and only after the server took it.
- **Requests.** Only the generated client forms them, through `serverFetch`:
  only to the paired server's origin under `/v1/`, never following a redirect.
- **Pages**, in the design the owner settled on 2026-12-17 (`design/`): the
  sidebar and the list sit on the ground and only the open thing is the
  sheet (`app/ui.tsx` holds the design's components). The Inbox is a list and
  the sheet with the chosen item, its step bars and actions; with nothing
  waiting it says so and lists the working tasks. Tasks is a table on the
  sheet grouped by state (pending, working, queued, done, closed), each row
  with the four step bars (prepare, work, check, merge; a failed check is
  broken in two). A project's or a bot's page lists its tasks beside the
  sheet. Done's confirmation for the server's two refusal lines is a risky
  notice. The inbox's login link opens only if the server gave it and it is
  https. Below 900 points the window is narrow: icons only in the sidebar,
  the list alone, and a back button from the sheet. Packaging is a later task.
- **Themes** (`src/logic/theme.ts`). A theme is a file in the W3C Design
  Tokens format (`$value`, `$type`, `$description`, aliases such as
  `{color.now}`) checked by `theme.schema.json`: the 29 colors, the fonts
  (`sans`, `read`, `mono`), the sizes, radii, spaces and the disabled
  opacity, and no other names. The four built-in themes (`themes/`, light,
  dark, paper and paper-dark) are the design system's tokens. A person adds
  or overrides one with `<id>.tokens` in the `themes` folder beside
  `desktop.json` (the old app's theme files there end in `.json` and are not
  read); a file may name the built-in theme it extends
  (`$extensions."io.operad.desktop".extends`, also implied by a built-in
  theme's id) and give only the tokens it changes. A file is refused with one
  line (shown at the foot of the sidebar), and the built-in theme stays,
  when it breaks the schema, misses a token, has an alias loop, or when a
  text-on-ground pair the design names is below its contrast (WCAG 2.x, 4.5:1
  for text, 3:1 for `step` on `ground` and `sheet`). `desktop.json`'s
  `"theme": { "light": …, "dark": … }` (`desktop.schema.json`) chooses one
  theme for each appearance of the system; the defaults are light and dark.
  The theme is made nsh's with `setTheme`; `nsh.json` holds the built-in light
  and dark themes for the first frame, and a test keeps it equal to them. The
  terminal follows the theme: it sits on the sheet in the theme's ink.
- **Fonts and icons.** Geist (OFL) for the interface, Newsreader (OFL) for
  titles, questions and chat text in the paper themes, JetBrains Mono (OFL)
  for ids, commands and code ship in `app/fonts/` with their licenses,
  imported for their side effect. PingFang SC and Songti SC come with macOS;
  Noto Sans SC and Noto Serif SC follow them in the lists. The icons are the
  design's set (`design/system/assets/icons`, copied into
  `src/logic/icons.ts` and kept equal by a test). nsh draws an icon from its
  SVG text with the theme's colors filled in, so neither color depends on
  its SVG renderer knowing CSS `var()`; the current page's sidebar icon has
  its one marked stroke in `now`.
- **The chat page** (`app/chat.tsx`), one for a bot, project or task. It
  reads the chat, then follows its stream from the read's last event id and
  reconnects with the last id it saw (`src/logic/chatstate.ts`): output
  pieces apply at their `from` and clear when the agent's message comes, and
  a message, question or sent reply is shown once by its id. Messages are
  nsh's `TextView` (streamed Markdown, code highlighted by its language); a
  `mermaid` block is drawn by the native module through the code block hook
  once the message is whole, and stays code when it cannot be drawn. Links
  in an agent's message only report a press: nothing opens. The list is
  inverted: it rests at the bottom and keeps its place while a reply grows.
  A message's attachments are named. The draft is sent with Return or Send,
  never while an input method composes. Questions are answered in place and
  stay, read only, with their answer. A task's chat has its state, reason or
  step, and its actions; a reply that opened a new task opens its chat.
  `src/logic/chatpage.ts` holds the page's own logic, tested with `bun:test`;
  `chat-check/` runs the page alone under `nsh test` on a fake of the
  generated client, whose requests and stream the test answers as the
  embedding app (nsh's `host`), so the app itself is granted no `host`.
- **Menu bar.** The menu bar item below, on nsh's tray (`app/menubar.ts`).
- **Terminal.** The Terminal page below, on nsh's own terminal element
  (`app/terminal.tsx`).

`nsh.json` grants what this needs: the tray (`application`), windows, the home
folder's path, http to any host but only under `/v1/`, reading and writing
under the home folder (the settings and `serve.json`; nsh also needs the home
folder as a write root to run `operad` there), running `operad` with
`OPERAD_HOME`, and opening https links.

```sh
cd app && nsh check && nsh test   # verify-desktop.sh runs both, chat-check and operad-path-check
cd app && nsh run App.tsx         # the app, in a development host
```

## How the window reaches the server

The window builds every request with the generated client. Its `fetch` hands
the request to the shell over Electrobun's RPC (the page is on another origin
than the server, which sends no CORS headers); the shell sends it to the server
in use with the token, so the token never reaches the window. The shell
sends only paths under `/v1/` on the server's own origin, and refuses any other. A chat's stream
comes back as `chunk` events and is read with the generated `readEvents`.

The window never asks the shell to open a URL. For the inbox's login link it
names the item; the shell reads that item from the server itself and opens
its link only if it is https (`src/logic/links.ts`). The tray does the same.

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

`src/logic/tray.ts` (a simpler CodexBar, owner 2026-12-16). The title says how
many things wait in the inbox and the share left in the tightest usage window
of all agents (`3 · 12%`). The menu lists the inbox, then one row per agent in
use from `GET /v1/settings/agents/usage`: a bar of its tightest window's share
left and when it resets, with a submenu of all its windows and when they were
last read. A stale or failed row stays, with a line saying why. No cost,
tokens, charts or past windows. It reads the inbox every 30 seconds and the
usage every 5 minutes on an injected clock, and both again when the app is
reopened (the Electrobun app also when the icon is clicked). It is the native
tray menu, not a window of its own.

In the Native Shell app (`app/menubar.ts`) the clock is the app's own
`setTimeout`, which `nsh test` runs on a manual clock; the inbox page hands
what it read to the menu bar, so a task done there leaves the count at once.
nsh's tray reports a primary click only in place of opening the menu, so the
menu does not read again as it opens; choosing an entry opens the app's window
on that page. `nsh test` cannot choose a tray entry (a stub of `Tray.set` gets
the menu without its functions), so what an entry does is tested with
`bun:test` (`nativeMenu`, `MenuBar.choose`).

## The Terminal page

`app/terminal.tsx` in the Native Shell app, on nsh's own `Terminal` element,
with its state in `src/logic/terminals.ts`; `src/mainview/pages/terminal.tsx`
in the Electrobun app. Both use the server's `/v1/terminals` resources
(`src/connection/terminals.ts`): a terminal in a project's folder or the home
folder, running a command or the login shell, kept by the server while the app
is closed. The server serves terminals only to a request straight from its own
computer, so the page works only against this computer's server. It keeps at
most 8 terminals, starts each shell with a reduced environment (HOME, PATH,
SHELL, USER, LOGNAME, LANG, LC_*, TERM, TMPDIR), hangs up the terminals an app
started when that app's token is revoked, and drops an ended terminal once a
stream read its end (or an hour after it ended); the page then keeps the ended
terminal's tab and output until it is closed. In the Native Shell app the
app, not the page, holds the terminals of the server in use: switching tabs or
pages neither loses output nor opens the stream again, and each terminal's
input goes in the order typed. A stream opened again (the server restarted)
clears the screen first, as the server sends its kept output anew. The
Electrobun app's screen is xterm.js (`src/mainview/xtermscreen.ts`, loaded when
the page opens a terminal); its tests pass a fake screen. Narrower than the old
app's: no groups, split panes, themes or WebGL, and the server keeps the last
256 KiB of output instead of a headless screen.

Checked on the macOS host (2026-12-17, nsh 0.10, `nsh test --target macos`
against a real server and shell): Esc, Ctrl+C (which interrupts a running
command in the login shell), Shift+Tab and a Cmd+V paste of text with Chinese
in it reach the program as the bytes a terminal sends. Chinese typed through
an input method was checked only headless: the host's test agent cannot type
into the terminal element.
