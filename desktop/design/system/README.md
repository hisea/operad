operad is a desktop app for one person who talks to bots and gives tasks to coding agents. An agent works, checks run, the person accepts, the change is merged. The interface is calm: one sheet of paper on a quiet ground, and color only for what is happening now.

## Content fundamentals

- Write plain, direct sentences. State facts; no exclamation marks, no emoji, no marketing tone. Real copy: "The server now refuses a revoked token at once." "This task has not passed its checks on the latest work."
- Sentence case everywhere. Buttons are a verb or the state they lead to: Answer, Done, Close, Run checks again, Move to front.
- A task is Queued, Working, Pending, Done or Closed. The Inbox holds only what waits for the person. The words a person sees are listed in the repository; a new one needs the owner's agreement.
- A task is named by its title. Its id, `261217-c4wd`, is set in `id` and `weak`.
- Agents keep their own names in lowercase: claude, codex, grok, pi.
- Times are short: 2m, 1h, 3m 48s. Use tabular figures.

## Visual foundations

- **Raised and wells.** A thing a person can press or read as one piece is a raised surface: `lift` with `lift-shadow` (`op-lift`). That is a secondary button, the selected row or pill, the card of facts on a task (`op-card`), the message field and the question card. Things of one kind that are chosen among sit in a well (`well`, `op-well`): a group of task rows, the filter, a chain's link pills; the chosen one is the raised surface in it. In the Inbox list the selected row is raised on the sheet, without a well. `lift-shadow` is the only shadow besides `pop`; nothing else has one.
- **Radii.** `radius-20` for the sheet, the message field and the question card. `radius-16` for blocks: a well, a card, a notice, a popover, a dialog, the person's message, a refused call. `radius-12` for what sits 4px inside a well or 8px inside a `radius-20` card: task rows, list rows, options. Buttons, the filter and its pills and the answer field are pills (`radius-pill`); icon buttons are round. Sidebar items and menu items keep `radius-8`, the steps line `radius-6`. Never the same radius on a thing and the thing it sits in.
- **Glass and paper.** A window has two surfaces and no more. The sidebar is the system's translucent material, tinted with `ground` (`op-glass`); what is behind the window shows through it. Everything else is one `sheet`, 8px from the window's edge, `radius-20`, a 1px `edge`, no shadow. The list and the open thing are divided by one `edge` line. What stands out inside the sheet does so by being raised or by sitting in a well (see Raised and wells), not by a colour block.
- **Fill is for the chosen and the person.** `fill` marks the chosen option, the field you type an answer in, and a message the person or a session sent. Nothing else is filled.
- **The list.** Rows are grouped under the project's name (12px, `weak`) in the Inbox. A row has its title (14px, 500) with the time at the right, up to two lines in `mid`, then the steps with what waits. Rows have no lines between them and are 10px apart; the selected row is a faint tint with a 1px `edge` outline. The header shows the page's name and how many rows there are.
- **Navigation recedes.** Sidebar items are `weak`; the current page is a `hov` pill with `ink` text. No color, no badge.
- **Color means now.** `now` marks what is selected or focused, `step` the step a task is on. `err` is a failure, `warn` is usage that is nearly spent, `ok` is connected or passed. Everything else is neutral. Code is the one exception: keywords use `syn-k`.
- **One solid button.** A view has one `pri` button. Other buttons are `fill` or have no fill.
- **Space, not lines.** The only lines are the sheet's `edge` and those between the rows of a table or of findings in a chat. The Tasks page has none. Groups are separated by 24 to 26px.
- **A border, almost no shadow.** Depth comes from a ring and a small step in tone. `card-shadow` is for cards, `lift-shadow` for controls, `soft-shadow` for the message field and the question card; only `pop`, for menus, popovers and dialogs on the `menu` ground, has a spread shadow. No gradients, no glow, no icon in a tinted square.
- **Sizes come from two short tables.** Type sizes: 12, 13, 14, 15, 16 and 26 (17, 18 and 27 for the three reading styles of the paper themes). No half pixels, nothing under 12. Spacing, for padding, gaps and margins: 2, 4, 6, 8, 10, 12, 16, 20, 24, 32. A value outside the tables is a mistake, with two exceptions: the fixed sizes under `size` (a control is 30 high, the list column 316 wide), and the negative margin that hangs a borderless button past an edge so its glyph sits on it. Things that should line up share one edge instead of each having a number that happens to match: the toolbar and the text under it are both 32 in.
- **Motion.** Only what is running moves all the time (the pulse: 1.6s a round, opacity 1 to 0.4). Everything else moves once and for at most 260ms: hover and press fills 120ms ease-out; the chosen pill slides to its place in 260ms on a spring with a slight bounce; a row, a list of runs or a fold opens in 220ms `cubic-bezier(.2,.8,.2,1)` while its content fades in 120ms; a menu comes in 140ms (scale 0.97 to 1 from its anchor, with a fade) and leaves in 100ms; a dialog and its scrim take 180ms; the steps strip under the toolbar fades in 120ms without moving the text. Nothing follows the pointer and nothing loops when idle. Numbers are tabular and change in place. Under reduced motion a slide jumps, an opening appears at once, a menu only fades and the pulse is still. The values are starting points to tune in the app.
- **Type.** Geist for the interface, with PingFang SC for Chinese. Both Chinese faces come with macOS and are not bundled; where they are missing, use Noto Sans SC and Noto Serif SC. Interface text is 13px by default, nothing under 12px, weights 400, 500 and 600. The open thing has one `title`. Chats are set in `reading`. JetBrains Mono is only for ids, commands and code.
- **Never color alone.** A state always has words beside its color, and a failed step is also broken in two.
- **Contrast.** Text reads at 4.5:1 or better on the grounds its note names, in all four themes; `step` and the focus ring at 3:1 or better on `ground` and `sheet`. `edge` and `faint` are below that and never carry meaning alone.
- **Motion.** Nothing moves by itself except the caret of a streaming reply.
- **Focus.** A 2px `now` ring. A field shows it when the caret is in it.

## Themes

Four themes, set with `data-theme`: `light` (first), `dark`, `paper` and `paper-dark`. Layout, sizes and components are the same in all four. Never write a hex in a component.

- **Paper** is the earlier Paper theme brought to operad, in light and dark: warm paper and brown ink, or dark brown paper and cream ink, with a russet primary button.
- In both paper themes, `title`, `question` and `reading` are set in Newsreader with Songti SC for Chinese, one size larger and with a 28px line for reading: `title-paper`, `question-paper`, `reading-paper`. `bundle.css` does this through `--read`. The sidebar, lists, tables and buttons stay in Geist.
- In both paper themes, `step` is ochre. The russet `now` and the red `err` are too close to tell a running step from a failed one.
- The terminal follows the theme: it sits on `sheet`, with no dark slab in a light theme.

## Layout

- Sidebar `sidebar` (196px), then the frame: in the Inbox and a project the list, `list-column` (316px), and the open thing. Tasks, Terminal and a task opened from Tasks have no list.
- The sheet's header is `toolbar` (56px): on the left where you are (the project, a slash in `faint`, the task's id in mono), on the right the actions. The id shows only there. The line under the title has the steps, the state, and at its right end the model. Text is centered in a column of `chat-column` (760px), the same beside a list and without one; where the sheet is narrower the column takes what there is.
- **Way back.** A task opened from a page without a list fills the sheet. Its toolbar starts with a chevron and the name of the page it came from (Tasks, Inbox), before the project and id. That button, Escape, ⌘[ and the item in the sidebar all go back, to the same filter and the same place in the list.
- **Actions.** From right to left: the solid button (Done), Run checks again, More. A working task has only More; a task that is done or closed has no actions. Once the title has scrolled away, the toolbar shows it after the back button, 13px, weight 500, cut with an ellipsis.
- **Scrolling.** The list, the Tasks page and the chat scroll each on their own. The toolbar and the message field stay. A chat opens at its newest message.
- The window has no title bar of its own above the design: the traffic lights sit in the sidebar's first 52px.
- **Connection.** The dot beside "This computer" is `op-conn`: filled `ok` when connected, a hollow `weak` ring (`off`) when not, with the words "Reconnecting…" in place of the name when the sidebar is open. Shape and words change, not only the color.
- **Controls.** A sidebar item, a row of the list, a row of the Tasks table and a row of the menu bar are buttons: each takes keyboard focus and Return opens it. The whole message field focuses its input.
- **The sidebar closes.** A button beside the traffic lights closes it to `sidebar-icon` (72px): icons only, a project as its first letter in a square, a `now` dot in place of the count. The same button, under the traffic lights, opens it. The app remembers the choice.
- In a narrow window the list goes away, a back button leads to it, and the sidebar is closed.
- **The Tasks page** is a table with rows of `table-row` (50px), grouped by state in the order Pending, Working, Queued, Done, Closed. It is as wide as the sheet less 40px at each side, at most 1120px, and its title and filters keep the same edges.
- Its columns: the title takes all free width, never under 240px; steps 104, id 108, model 140, actions 84, with 16px between. When the title would go under 240px, the model goes first, then the id. The model is the part after the last slash; the queue is not shown. Actions are Done for a pending task and More; Run checks again, Move to front and Close are in More.
- **The empty Inbox** has no list column. It is one page: the title, "Nothing waits for you", then the working tasks as a group with its count, in the same rows as on Tasks. When something starts to wait, the list comes back. With nothing working either, only the first two lines stay.
- The failed step comes from the result of the checks, never from words in the reason.
- **Done on a task whose checks failed** is the secondary button, never the solid or the red one. It accepts nothing by itself: it opens the task, if it is not open, with a `Notice` of the class `risk` under the title, and only Done anyway there accepts. Close works the same way. Red shows only after the person has said what they want.
- **While a question is open** the task has one field, the question's own; `MessageField` comes back when it is answered. An answer is text only, and the agent reads no other message before it has the answer. Files go with the next message.
- **Usage in the menu bar:** the column of times has the heading "resets in".
- Messages to the agent are on `fill`, the person's at the right. An agent's messages have no bubble. See `Transcript`.

## Iconography

- Icons are inline SVG on a 24×24 grid: stroke 1.9, round caps and joins, large corners, as little detail as reads at 16px. They are shown at 16px in `currentColor`.
- Each of the six sidebar icons (`inbox`, `tasks`, `term`, `stack`, `bot`, `gear`) has one stroke that takes `var(--mark, currentColor)`. On the current page's sidebar item `--mark` is `now`, so one stroke is colored; everywhere else the icon is one color. No other icon has a second color.
- The drawn set, with the sidebar icons first, is in `assets/icons/`, one SVG file for each icon. An icon that is not there comes from Lucide (ISC license, keep its notice) with its stroke set to 1.9. A task row starts with a 16px state icon drawn on a 20×20 grid with a 1.5 stroke: an outline for not started, half or three-quarters filled for working, a solid disc with a mark cut out for a result (check, cross, exclamation mark, question mark).
- No emoji, no icon font, no filled icons.
- The product name is set in plain type: "operad".

## Terminal

The terminal sits on `sheet` and gets its own 16 colors in each theme (nsh's `Terminal` palette), because a program's usual bright yellow and green cannot be read on white. Each reads at 4.5:1 or better on `sheet`. Background `sheet`, text and cursor `ink`. In the light themes the bright colors are the darker ones, and white is a grey; a program that paints its own background may still look different.

| Color | Light | Dark | Paper | Paper dark |
|---|---|---|---|---|
| black | #1A1A1E | #92929D | #2B2722 | #A89A88 |
| red | #C3242C | #F58086 | #A33A2A | #E88A78 |
| green | #1D7A4B | #62C795 | #3F6B45 | #8FBF98 |
| yellow | #8A5A00 | #EDB04F | #805212 | #E3B34F |
| blue | #35569E | #8FAEF0 | #3F5F8A | #9DB4D6 |
| magenta | #8A3FA0 | #CF9AE0 | #80497A | #D0A0C6 |
| cyan | #0F7285 | #6CC5D6 | #2F6B6B | #8CC0BC |
| white | #65656F | #BEBEC7 | #6A5F51 | #C8BAA6 |
| brightBlack | #65656F | #92929D | #6A5F51 | #A89A88 |
| brightRed | #B01E26 | #FF9CA1 | #8F3022 | #F2A595 |
| brightGreen | #176B40 | #84DBAE | #345C3A | #A9D2B1 |
| brightYellow | #7A4F00 | #F7C778 | #70470E | #EFC978 |
| brightBlue | #2B4A8F | #AFC6F7 | #345279 | #B7C9E4 |
| brightMagenta | #7A338F | #DDB4EA | #703E6B | #DFB9D6 |
| brightCyan | #0B6374 | #92D8E5 | #275D5D | #A8D3CF |
| brightWhite | #4D4D56 | #EDEDF0 | #54493E | #E8E0D4 |

## Components

`Button`, `Steps`, `Row`, `SidebarItem`, `Tabs`, `Question`, `Transcript`, `MessageField`, `Notice` and `FormField` are plain HTML with `op-` classes from `components/bundle.css`. Load the tokens stylesheet first, then `bundle.css`, and put `op-surface` on the window root. Add `op-ground` where a part sits on the ground.

The components of the earlier design (`ActionBar`, `StageCard`, `StateGlyph`, `StateTag`) are under `archived/`. They use tokens that no longer exist; do not use them.
