# desktop

The desktop app on Native Shell (nsh), rewritten for this repository's fixed
HTTP interface in step 7 of `docs/backlog/rewrite.md`. It must run on macOS and
Windows. It keeps the old operad-desktop app's identity, settings folder and
design tokens where that was worth keeping; its code is written again, never
imported. The old app is retired.

## Layout

| Path | What it is |
|---|---|
| `src/api/operad-api.ts` | the generated types and requests (`bun scripts/generate-api.ts` at the root); the only code that forms a request to the server |
| `src/logic/` | the app's logic, free of Bun and nsh: the words (`words.ts`), pairing, the request guard (`request.ts`), this computer's server (`service.ts`), the app's connection (`session.ts`), settings, task controls, the chat's state and page, the tray's lines, the Terminal page's state |
| `app/` | the Native Shell app (nsh 0.11, `io.operad.desktop`, "operad"): the fixed pages, the chat page and the tray; `App.test.tsx` runs headless with `nsh test` |
| `chat-check/` | the chat page alone on a fake of the generated client, for `nsh test` |
| `chat-measure/` | how long a made chat of 30 and of 300 messages takes to open; prints, asserts nothing, run by hand |
| `operad-path-check/` | the check that `app/operad.ts` finds `operad` through PATH's absolute folders |
| `native/nsh-keychain/` | the nsh module (Rust) that keeps secrets in the system keychain |
| `native/nsh-appicon/` | the nsh module (Rust) that sets the running app's icon and says where its bundle's Resources are |
| `native/nsh-apps/` | the nsh module (Rust) that says which apps are installed and shows the system's panel for choosing one |
| `test/` | `bun:test`: `test/logic/` the logic's tests, and `test/fake.ts`, the fake of the generated client shared by the tests |

## The Native Shell app

The app is `app/` on Native Shell (nsh) (owner, 2026-12-17). It keeps the
identity `io.operad.desktop`, the name "operad" and the old app's settings
folder (`desktop.json`, which also notes `askedService` once the person was
asked).

- **The server.** The app never starts `operad serve`. When no server answers
  on this computer (`serve.json` in `OPERAD_HOME`, else `~/.operad`), it
  asks once and registers the server as the person's service with
  `operad serve install`, then waits for it to answer, and makes its token
  with `operad serve token --client "operad desktop"`. A release build
  (`scripts/desktop-package.ts --release`) carries the server and Bun: it
  copies them to `~/Library/Application Support/io.operad.desktop/server/` and
  runs `operad` from that copy (`src/logic/bundled.ts`). Any other build does
  not carry `operad`: a packaged app runs it through `/usr/bin/env` with the
  PATH stored when it was packaged (`app/launchpath.ts`), and a run from source
  runs `operad` from the host's PATH. All of them run it in the home folder
  (`app/operad.ts`). nsh looks the name up in PATH's absolute folders only, in
  order, passing over empty and relative entries; `operad-path-check/` checks
  that for real. When none of them has `operad` the app says so. nsh 0.11
  gives a child no environment of its own, so `operad` itself runs from source
  with the host's PATH as it is, relative entries included. A person who said no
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
  the list alone, and a back button from the sheet.
- **Updates** (`src/logic/update.ts`, `app/updates.ts`). A packaged app looks
  for its update at `/updates/desktop/latest.json` of the server it uses, a
  release build at the GitHub releases of hisea/operad; when one is downloaded
  and checked, it offers "Restart to update". A run from source finds none.
- **Themes** (`src/logic/theme.ts`). A theme is a file in the W3C Design
  Tokens format (`$value`, `$type`, `$description`, aliases such as
  `{color.now}`) checked by `theme.schema.json`: the colors (with the
  raised look's surfaces `lift`, `well` and `menu`), the fonts
  (`sans`, `read`, `mono`), the sizes, radii, spaces, the shadows (`lift`, `card`, `soft`, `pop`, `pri`) and the disabled
  opacity, and no other names. The four built-in themes (`themes/`, light,
  dark, paper and paper-dark) are the design system's tokens. A theme file may leave out `menu` and `card`: `menu` is then its `lift` surface and `card` its `lift` shadow. A person adds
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
  imported for their side effect. Chinese uses the system font: PingFang SC
  on macOS and Microsoft YaHei on Windows; Noto Sans SC follows them where
  neither is present, also in the paper themes' titles and chat text. The icons are the
  design's set (`design/system/assets/icons`, copied into
  `src/logic/icons.ts` and kept equal by a test, with the raised look's
  thinner strokes: 1.9 on the 24 grid and 2.9 for the dots). nsh draws an icon from its
  SVG text with the theme's colors filled in, so neither color depends on
  its SVG renderer knowing CSS `var()`; the current page's sidebar icon has
  its one marked stroke in `now`.
- **The chat page** (`app/chat.tsx`), one for a bot, project or task. It
  reads the chat, then follows its stream from the read's last event id and
  reconnects with the last id it saw (`src/logic/chatstate.ts`): output
  pieces apply at their `from` and clear when the agent's message comes, and
  a message, question or sent reply is shown once by its id. Messages are
  nsh's `TextView` (streamed Markdown, code highlighted by its language); a
  `mermaid` block is drawn through the code block hook by the open source
  package [nsh-mermaid](https://github.com/2fa0/nsh-mermaid) (Apache-2.0),
  once the message is whole, in the theme's colors
  (`src/logic/diagramtheme.ts`), at its own size and at most as wide as the
  column, and stays code while it is drawn or when it cannot be. The colors of
  pie slices, journey boxes, gantt bars and a chart's series are steps of the
  theme's `now`, `ok`, `warn`, `err` and `step`, set by custom CSS over the
  package's own; a gantt's critical bar is `err`. Other kinds (timeline,
  mindmap, git graph, kanban, treemap, radar, venn) keep the package's colors,
  turned from `now`. `nsh.json` asks for the package's release 0.9.0, and
  `nsh.lock` pins its commit. Links
  in an agent's message only report a press: nothing opens. The list opens at
  its end and keeps its place while a reply grows. The page reads the newest
  40 messages (`?limit=`) and the ones before them as the person scrolls up
  (`?before=`); a server that does not know these answers with the whole chat.
  nsh's `List` takes one height for the rows it has not made, which the page
  works out from the length of the messages (`messageSize`).
  A message's attachments are named. The draft is sent with Return or Send,
  never while an input method composes. Questions are answered in place and
  stay, read only, with their answer. A task's chat has its state, reason or
  step, and its actions; a reply that opened a new task opens its chat.
  `src/logic/chatpage.ts` holds the page's own logic, tested with `bun:test`;
  `chat-check/` runs the page alone under `nsh test` on a fake of the
  generated client, whose requests and stream the test answers as the
  embedding app (nsh's `host`), so the app itself is granted no `host`.
- **The wiki** (`app/wiki.tsx`, boards `Wiki*`), opened by Wiki in the
  sidebar under Terminal: the knowledge base the bots write, read only. The
  list beside the sheet is the folder tree (notes first, then folders; a
  closed folder shows how many notes it holds) with the field that searches
  the text; the sheet is one note with its folders and name in the bar, its
  title, tags, Markdown and "Linked from". A `[[link]]` opens its note, or
  the page that says no note has that name; ⌘P (or the bar's button) opens
  Find a note, and ⇥ there takes the words to the search of the text. The
  logic is `src/logic/wiki.ts`; `app/wiki-check.tsx` runs the page alone
  under `nsh test`.
- **Menu bar.** The menu bar item below, on nsh's tray (`app/menubar.ts`).
- **Terminal.** The Terminal page below, on nsh's own terminal element
  (`app/terminal.tsx`).

`nsh.json` grants what this needs: the tray (`application`), windows,
notifications, the home folder's path, http to any host but only under `/v1/`, reading and writing
under the home folder (the settings and `serve.json`; nsh also needs the home
folder as a write root to run `operad` there), running `operad` with
`OPERAD_HOME`, and opening https links.

```sh
cd app && nsh check && nsh test   # verify-desktop.sh runs both, chat-check and operad-path-check
```

## Requests and pairing

Only the generated client forms requests. It sends them through `serverFetch`
(`src/logic/request.ts`): only to the paired server's origin under `/v1/`,
never following a redirect, so the token reaches no other origin or path. A
chat's stream is read with the generated `readEvents`.

The token is kept in the system keychain through `nsh-keychain`, service
`io.operad.desktop`, account the server's address (macOS Keychain or Windows
Credential Manager), and only after the server took it. A token the server
refuses is dropped and pairing is shown. The choice of server is in
`desktop.json` in the old app's settings folder
(`~/Library/Application Support/operad-desktop/` on macOS,
`%APPDATA%\operad-desktop\` on Windows, `~/.config/operad-desktop/` on Linux).
The old app's files there (`settings.json`, `themes/` and `bin/`) are left as
they are: this app does not read or overwrite them. The old app is retired.

For the inbox's login link the app reads the item from the server itself and
opens its link only if it is https (`src/logic/links.ts`).

## Run and check

From the repository root:

```sh
bash scripts/verify-desktop.sh   # install, type check, bun test, native modules, app
```

From `desktop/`:

```sh
cd app && nsh run App.tsx         # the app, in a development host
```

The app icon is the operad mark in four looks, `assets/icon/<look>/` for
`light`, `dark`, `paper` and `paper-dark`. The packaged app's own icon is the
dark one, named by `icon` in `app/nsh.json`. In Settings > App icon a person
chooses the look that the Dock and the app switcher show while the app runs
(`appIcon` in `desktop.json`, dark at first); `native/nsh-appicon` sets it at
each start and at once when it changes, as nsh sets the icon only once. macOS does not mask an app's icon, so the file has Apple's icon
grid itself (an 824×824 body with continuous corners and a shadow on a
1024×1024 canvas), `AppIcon-macos-1024.png`. `bun scripts/macos-icon.ts` makes
it from the full-bleed `AppIcon-1024.png` beside it, for each look, with the copy
in `app/icons/` that the app ships; run it after a change to one.

`src/api/operad-api.ts` is also compiled by the root `tsconfig.json`, because
the server's tests use the generated client.

## The menu bar

`src/logic/tray.ts` (a simpler CodexBar, owner, 2026-12-16) and the `MenuBar`
board. The icon is the operad mark in the menu bar's own color; the title
beside it says how many things wait in the inbox and the share left in the
tightest usage window of all agents (`3 · 12%`), a part left out when there is
none. A click on the icon opens the panel (`app/panel.tsx`) in a small popup
window under it: first what waits for the person (title and age, the reason and
the app's own step bars; a question shows its text and its task's steps; at
most eight, tasks in review not counted), then one row per agent in use from
`GET /v1/settings/agents/usage` (name, bar, share left, when it resets, under
the one heading "resets in"), then Open operad (⌘O), Settings (⌘,) and Quit
operad (⌘Q). A row's bar and share are in `warn` when 15% or less is left, the
limit the context ring uses (`NEARLY_USED_UP_PERCENT`). A click on a row opens
its other windows below it, one at a time. A stale or failed row stays, with a
line saying why. No cost, tokens, charts or past windows.

The panel closes on a second click on the icon, Escape, a click elsewhere or a
choice. It is placed by `placePanel` (centered under the icon, kept inside the
display that holds the icon, over the icon when the icon is in the lower half
of its display) and keeps its top edge when its height changes. Opening it
reads the inbox and the usage again; it has no timer of its own. The inbox is
read when the server's change stream says it changed, and every 30 seconds only
while that stream is away; the usage every 5 minutes on an injected clock and
when the change stream says a reading of a plan ended or begins again; both
again when the app is reopened. The app's one owner of the held inbox
(`src/logic/heldinbox.ts`) orders every inbox read and gives what it accepts to
the sidebar, the pages and the menu bar. A secondary click, and a system that
does not say where its icon is (always Linux), show a native menu with the
waiting items and the three entries instead, with "Restart to update" above
Quit when an update waits.

In the Native Shell app (`app/menubar.ts`) the clock is the app's own
`setTimeout`, which `nsh test` runs on a manual clock; the inbox page hands
what it read to the menu bar, so a task done there leaves the count at once.
`nsh test` cannot call a tray's `onClick` or choose a native menu entry (a stub
of `Tray.set` gets its options without their functions), so the app listens
for the host messages `tray-click` and `tray-choose` and the tests send them;
`nsh test` opens the popup as a headless window (`app.windowIds()`), and the
panel alone is tested in `app/panel.test.tsx` in both languages.

## Notifications

macOS only (`docs/backlog/notifications.md`). `desktop.json`'s `notifications`,
off by default, is the switch in Settings > Notifications. While it is on, an
item that is new in the held inbox is a notification: the task's title and its
inbox line, a question under the name of its task or bot, or the Tailscale
login. The first inbox after a start or of another server is not told, nor an
item that comes while the app's window is in front with the inbox or the item's
chat. One change of the inbox shows at most three, then one line for the rest.
An item that leaves the inbox takes its notification away, and one that is back
is told again. The line for the rest is taken away once any item it counts
leaves: macOS alerts again for a notification that replaces another, so its
number cannot be corrected quietly. The Dock icon has the count while the switch
is on. Turning the
switch on asks for the system's permission when it was never asked; when the
system refuses, a line under the switch says so, read again each time the app
comes to the front.

The rules are plain functions (`src/logic/notices.ts`); `src/logic/notifier.ts`
tells them to the system through a port, which `app/notifications.ts` makes of
nsh's `Notifications`. The id of a notification holds what a press opens, so a
press that starts the app opens it too. macOS shows notifications only for the
packaged app: run from its source the permission is `unavailable` and the
switch is disabled. `nsh test` has none either: the tests stand in for
`Notifications` and send a press as the host message `notification-press`.

Closing the window on macOS hides it (`src/logic/mainwindow.ts`), so the app
goes on following the inbox, and the Dock, the menu bar or a press brings the
window back as it was. The app must be running: after Quit there are none.

## The Terminal page

`app/terminal.tsx` in the Native Shell app, on nsh's own `Terminal` element,
with its state in `src/logic/terminals.ts`. It uses the server's
`/v1/terminals` resources (`src/connection/terminals.ts`): a terminal in a
project's folder or the home folder, running a command or the login shell, kept
by the server while the app is closed. The server serves terminals only to a
request straight from its own computer, so the page works only against this
computer's server. It keeps at most 8 terminals, starts each shell with a
reduced environment (HOME, PATH, SHELL, USER, LOGNAME, LANG, LC_*, TERM,
TMPDIR), hangs up the terminals an app started when that app's token is
revoked, and drops an ended terminal once a stream read its end (or an hour
after it ended); the page then keeps the ended terminal's tab and output until
it is closed. In the Native Shell app the app, not the page, holds the
terminals of the server in use: switching tabs or pages neither loses output
nor opens the stream again, and each terminal's input goes in the order typed.
A stream opened again (the server restarted) clears the screen first, as the
server sends its kept output anew. Narrower than the old app's: no groups,
split panes, themes or WebGL, and the server keeps the last 256 KiB of output
instead of a headless screen.

Checked on the macOS host (2026-12-17, nsh 0.10, `nsh test --target macos`
against a real server and shell): Esc, Ctrl+C (which interrupts a running
command in the login shell), Shift+Tab and a Cmd+V paste of text with Chinese
in it reach the program as the bytes a terminal sends. Chinese typed through
an input method was checked only headless: the host's test agent cannot type
into the terminal element.
