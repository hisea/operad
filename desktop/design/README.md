# The desktop design

The design the owner settled on 2026-12-17 (direction A; themes light, dark,
paper and paper-dark), copied here from the design artifacts so a task can read
it. The artifacts stay the source of truth: the design system and the boards of
every page in four themes, both private to the owner.

- `system/`: the design system. Read `system/README.md` first, then
  `system/tokens.json` (every color, size and type token, per theme),
  `system/components/bundle.css` and `system/components/<Name>/README.md` with
  its `preview.html`.
- `boards/`: the pages, as the design tool's markup. They do not render outside
  the tool (they load the tool's own script); read them for structure, classes,
  sizes and words. Plain names are the light theme; `InboxDark`,
  `InboxPaper`, `TaskReviewDark` and `TaskReviewPaper` show the other themes.

The words on the boards that are not in ADR 0002 D2 are not approved yet: the
owner reviews them after the pages are built.

Updated 2026-12-17 (design system 1797552837-6a90, boards 1797552835-8ad9)
after the owner's first look at the nsh app: TaskPending, TaskClose,
TaskReview and InboxRail are new, and so is the Transcript component. The
frame is a glass sidebar and one sheet: the sidebar is the system's
translucent material tinted with `ground` (solid `ground` where the material
cannot be had), the list has no ground of its own, and one `edge` line
parts it from the open thing. Rows have no lines between them; the selected
row is a light `ink` tint with an `edge` outline. The sidebar closes to
72px. Nested corners, no text under 12px, focusable rows and the
connection dot's two shapes come from an interface review.

Updated 2026-12-18 from design system version 1797565442-70d0 and canvas
version 1797565440-da46: the Transcript shows the agent's steps (its thinking
and tool calls) between its words, folded into one line with a count, with
failed calls marked and refused calls never folded away. The design's three
colour changes to `step` and `warn` were not taken: main keeps the values that
pass the contrast checks.

Updated 2026-12-18 from design system version 1797566067-42f5 and canvas
version 1797566106-6101: three radii (owner, 2026-12-18). `radius-14` for
free-standing blocks, `radius-8` for free-standing controls, `radius-6` for
what sits 8px inside a `radius-14` block.

Updated 2026-12-18 from design system version 1797569154-6458 and canvas
version 1797569162-2c47: the Tasks filter is pill tabs in an outlined track
(`op-filter`), and "Active" replaces "All" (owner, 2026-12-18).

Updated 2026-12-18 from canvas version 1797632088-44ed: `TaskScroll` and
`TaskScrollDark` show an opened task after the big title has scrolled out of
view (owner, 2026-12-18). Only the top bar stays: it then shows the task's
title, bar and state, and gets one `edge` line under it, the boundary between
what stays and what scrolls. In design system version 1797632341-893b the
opened steps list (`op-calls`) has no height of its own and does not scroll
inside, and its `op-run` line sticks to the top of the scrolling area; that
change is copied into `system/`.

Updated 2026-12-18 from canvas version 1797634356-9f6c: the column of an
opened task (title, rows, chat, message field) is 760px wide, was 680px
(owner, 2026-12-18). The big title wraps and shows at most two lines, then an
ellipsis; it never runs past the column. Chat, TaskPending, TaskClose,
TaskReview, TaskScroll and Language are copied again.

Updated 2026-12-18 from canvas version 1797634870-a174: every settled page is
copied again, so `boards/` holds the latest of each (owner, 2026-12-18). New:
`Chain` and `ChainDark` (tasks of one chain as a group on the Tasks page),
`ChainTask` and `ChainTaskDark` (an opened chain), and `TasksDark`. The chain
boards follow `docs/backlog/task-kinds.md`; six phrases on them are not
approved: "waiting for you", "second time", "failed 3 times", "sent back 3
times", "approved by you", "waiting for a place". The sidebar glass is 68%
`ground` on every board, as in `system/`; the two commits before this one had
copied nine boards with the canvas's 74% by mistake. Not copied: `TasksGlyph`
(a state icon on each row), which the owner has not settled, and the old
direction boards.

Updated 2026-12-19 from canvas version 1797665356-238c: the raised look
(owner, 2026-12-19, after three reference designs). Every board is copied
again, and `Composer` and `ComposerDark` are new. What changed:

- Controls are pills. A secondary button is a raised surface (`lift` with
  the `liftsh` shadow), the primary button is `pri` with a highlight
  (`prish`), an icon button is round. This replaces "no shadow": one soft
  shadow is allowed on controls, the selected row and cards, nowhere else.
- Wells. A group of task rows, the filter and the link pills sit in a well
  (`well`); the selected row or pill is a raised surface in it. In the Inbox
  list the selected row is raised on the sheet, with no well.
- Radii: 20 for the sheet, the message field and the question card, 16 for
  blocks, 12 for rows in a well and options, pills for controls. This
  replaces 14, 8 and 6 for those parts; small parts keep 8 and 6.
- An opened task shows Checks, Review and After it in one raised card with
  hairlines between rows. Page titles are 26px; a task row's title is 15px
  and its second line 13px.
- The message field is a raised card: add a file, the model's name (a menu
  with model, effort and access), a ring for the context used, and a round
  send button that is grey while the field is empty. `Composer` shows five
  states: empty, text with files, a reply running with messages waiting,
  the "/" list, and the model menu.
- Every task row starts with a 16px state icon (line 1.5 on a 20 grid);
  in a chain the head row has one and each link's icon sits under the
  title. The dots on chain links are gone.
- The merging icon comes from the old operad's integrating one (owner,
  2026-12-19); no board draws it. The phone uses the same icons.
- The line icons are thinner: 1.9 on a 24 grid, was 2.5.

## Later on 2026-12-19

The owner's decisions after the raised look, each on the boards named.

- The settings page (`Settings*`): a 56px bar, a 200px list of sections
  (Language, Theme, Fonts) and a 680px column. Theme has one row of
  swatches for when the system is light and one for when it is dark, and
  the theme files with Import and Remove; a file that fails its check is
  listed with the reason. Fonts has Interface, Reading and Code, each a
  family and a size, Reading and Code also a weight, and the interface
  scale. The English words on these boards are approved; the Chinese words
  on `SettingsZh` are drafts.
- In a task's chat the message field has the text, the
  model's name as plain text, the ring for the context used and the send
  button. `Composer` is the message field of a bot's chat and keeps the
  rest.
- The reading column is 760px everywhere, centered, and takes what the
  sheet leaves when that is less. The 600px column is gone.
- A row of the list beside the sheet has one height: the title, one line
  of text, the steps.
- The edge between that list and the sheet can be dragged (`InboxDrag`).
  The list is 260px to 420px wide and 316px to begin with; a double click
  on the edge returns it to 316px.
- Finished steps have a colour of their own, `past`: `#7E7E88` in light
  and `#85858F` in dark, so the current step is the one bar with a hue;
  in the two paper themes it is the value of `ink`, because the ochre step
  and a grey are equally light there.
- While an agent runs a step the current bar pulses (opacity 1 to 0.4 and
  back, 1.6s); a step that waits for the person does not move. Still with
  reduced motion.
- A running task ends with one line under its last message
  (`WorkingLine`, `ChainTask`): a pulsing dot, what the agent is doing,
  what it does it to, and the time. The words are approved: Thinking,
  Reading, Searching, Editing, Running, and Working when the agent does
  not say.
- A task's id outside a chat is a small pill (`TaskId`): mono, radius 5,
  a 6% `ink` tint, no steps. A click copies it, and for a second a check mark in
  `ok` and the word "Copied" (已复制) in `ink` stand centered in place of the
  id, in a pill of the same size (owner, 2026-12-20). In a chat the id chip keeps its steps
  (`ChipCopy`): a click on the id opens the task; under the pointer the
  steps turn into a copy mark, and a click there copies the id. The chip
  does not change its width. A row of the menu bar panel is one target that
  opens its chat and closes the panel, and the board draws no pill in it, so an
  id in its line stays plain text: a second target there would copy when the
  person means to open.
- The settings page has a fourth section, Tailnet (`SettingsTailnet*`):
  a switch for the Tailnet node of the computer the app is paired with,
  and under it the node's state: needs login with a Log in button,
  running with Log out, the node's name and address, or stopped with one
  line of reason. The words are approved in English and Chinese: the
  caption "This computer joins your tailnet as a device of its own, so
  the phone reaches it away from home." (这台电脑作为一台独立设备加入你的
  tailnet，手机不在家时也能连上它。), "The login page opens in the
  browser." (登录页会在浏览器里打开。), "Since 09:12 today" (今天 09:12
  起), Name (名称), Address (地址), and Tailnet 节点 for the switch. The
  caption names the paired computer; "This computer" stands for it.

The menu bar panel is 408px wide, and its usage rows use 104px for the name, 88px for the share, 88px for the reset time and 8px gaps (the `MenuBar` board has 52 / 60 / 92 and 12px gaps), and the share is 12px, because the real agent names (the longest, "Claude Max 20x", needs about 101px), the Chinese share and reset time and "no numbers yet" do not fit in the board's columns beside a bar of at least 72px.

Copied from design system version 1797665664-8583 on 2026-12-19, with
the column width at 760px as in version 1797699191-5f1b. On 2026-12-19
the owner ruled `weak` is `#9D9DA7` in dark and `#AC9E8B` in paper-dark
for contrast on `lift`; the terminal palette keeps its own `#92929D` and
`#A89A88`. The words on `Composer` are not approved, and nothing says the
server can do what it shows (queued messages, stop, the model menu, "/"
commands).

## Bots and scheduled tasks, 2026-12-20

Copied from canvas version 1797746951-ba08, `TasksScheduled` and
`ScheduledTask` from 1797747113-caa0; the request is
`docs/backlog/bot-new-design.md`. New: `SidebarNoBots`, `BotNew`,
`BotNewErrors`, `BotSettings`, `BotSettingsEnd`, `BotAccess`,
`TasksScheduled`, `ScheduledTask` and `BotAddProject`, each with a Dark twin,
and `BotNewZh`
and `BotNewNarrow` (640px).

- A new bot is made on the sheet, not in a dialog: name, agent, model,
  effort, access, folder, skills. The skills scroll with the page; Cancel
  and Create stay at its foot.
- A bot's settings are the same page with no save button. Remove asks in its
  own row. Two later groups, MCP servers and the person's own agent settings,
  go between Skills and Remove.
- `BotAccess`: the menu in the message field changes the access of this chat
  only, and marks the bot's own level "Default". Full access is in `warn`
  there and beside the message field, with no second question.
- `TasksScheduled`: Scheduled (定时) is a fourth filter and a list of its own;
  scheduled tasks do not stand among Active. A row has a clock instead of a
  state icon and no step bar; a paused one is dimmed. The other Tasks boards
  keep three filters until scheduled tasks exist.
- An opened scheduled row shows its latest five runs and a line that opens
  the page of the scheduled task (`ScheduledTask`): every run, by month,
  older ones loaded on scroll. A failure older than those five that nobody
  dealt with shows in the row's last result ("2 failed").
- `BotAddProject`: the question card a bot shows before a folder becomes a
  project.

Differences from the boards (the code differs on purpose):

- `BotAddProject` draws no row with the text of `.operad/project.json`. The
  card in the app has that row, for a new file and for one that is
  already in the folder, so the person sees exactly what is written before
  they agree. This is a decision of the lead against the board.

The owner decided on 2026-12-20: three access levels; the boards drew
four at first and show three since canvas version 1797748837-2d9b
(`plan` is "Ask first", `edits` "Edit its folder", `full` "Full access"), and
the words in English and Chinese.

Open: how long the server keeps runs. The words go
into ADR 0002 D2 with the code that shows them. Folder paths, models, skills
and task names on the boards are made up.

## The sidebar's groups and the icons, later on 2026-12-20

From canvas version 1797748253-0c72 and design system version
1797748256-120a. Copied: `SidebarTree` (the rule for the sidebar),
`SidebarNoBots`, `BotSettings`,
the design system's README, its SidebarItem and six icons. Every board
here was copied again from canvas version 1797748415-db8b, so each shows
this sidebar and these icons.

- Bots stand above Projects, in the 72px sidebar too, and in the phone's
  tab bar (owner, 2026-12-20).
- Projects and Bots open and close. The heading has an icon, the name and a
  12px arrow, down when open and right when closed; a click on it toggles.
- Open, a 1.5px line in `ink` at 16% (see-through, as the hairlines are, so it is always a little darker than the glass behind it in the light themes and lighter in the dark ones) runs down from the heading's icon and turns
  into each item with a curve of radius 8, ending 2px before it. Items have no
  icon and stand 32px in. The current page's item has the `hov` fill.
- The Bots heading keeps its plus, also when closed and with no bot.
- Projects' icon is `stack`; `folder` is gone, in the phone's tab bar and the
  New terminal dialog too.
- The corners of inbox, bot, side, copy, file and stack are 2.5 on the 24 grid.
- When the current page is in a closed group, its heading takes the `hov`
  fill, `ink` and weight 500. The 72px sidebar has no lines.

## The steps of a task, 2026-12-20

`ChainScroll`, `ChainRuns` (each with a Dark twin), `ChainRunsClosed` and
`ChainNarrow` (640px), copied from canvas version 1797778230-b7ad; approved by
the owner. They replace the pills of `ChainTask` and the small bars and state
word in the toolbar of `TaskScroll`, for a task with a chain.

- The pills stay in reach: when those of the header have scrolled away, the
  same pills stand in a strip under the toolbar, over the chat. Nothing above
  them, 12px below, then the hairline; both edges on the text column. The
  state icon and word stand at the strip's right end; when there is no room
  the word goes.
- One pill for each step, not for each run. A step that ran more than once has
  its count after the name ("Review 4"), in `weak`. A failed step has a 10px
  cross in `err`.
- The runs of the shown step are rows under the pills, newest first: closed at
  first, with only the shown run; a chevron opens them. A press on a row shows
  that run below, on the same page. One run: no chevron.
- Pills that do not fit scroll sideways in one line; the edge that hides some
  fades over 28px.

The strip is the owner's wish (2026-12-20). It differs from the board
`TaskScroll`, whose toolbar shows four small bars and the state word that
cannot be pressed: for a task with a chain the toolbar keeps the id only, and
the strip holds the pills and the state. A task without a chain keeps the
bars and the word. A bot's own chat has no strip. The
runs of a step have a count in the pill but no number; their accessible name
is the step's name and the count ("Review 4"), as there is no word for "runs"
in the list of words.

## Scheduled tasks, second drawing, 2026-12-20

Copied from canvas version 1797787854-252c (`TasksScheduled`, `ScheduledTask`,
each with a Dark twin); the owner approved them on 2026-12-20. They replace the
boards of the same names and what is said of them above where it differs:

- `TasksScheduled`: the opened row and its runs are one block (radius 12). The
  runs have no box of their own; a hairline (ink 9%) separates them from the
  row, their left edge is the title's, and their rows are 36 high.
- Both: a run that went well is quiet (its check icon `faint`, its word `weak`,
  its date `mid`, weight 400); a failed run stands out (the `err` cross, the
  word and the date in `ink`, the word in weight 500). The faint check is under
  3:1 on purpose: the word beside it says the state.

These four had the shadows the owner chose on 2026-12-20 ("a border, almost no
shadow") first; every board has them now, see the section "The kinds of raised things and their shadows".

## Motion, 2026-12-20

`Motion`, copied from canvas version 1797787854-252c; the owner approved it on
2026-12-20. The values are where to start: they are tuned in the app.

| What moves | How | With reduced motion |
|---|---|---|
| Hover and press fill | 120 ms ease-out, colour only | the same |
| The chosen pill to its new place (filter, step pills, the phone's tab underline) | 260 ms spring, damping ratio about 0.85 | jumps |
| Open and close (task row, runs, steps) | height 220 ms cubic-bezier(.2,.8,.2,1), content fades in 120 ms | at once |
| Menu and popover | in 140 ms, out 100 ms, scale 0.97 to 1 from its anchor with a fade, ease-out | fade only |
| Dialog | 180 ms, as a menu; the scrim only fades | fade only |
| The steps strip under the toolbar | fades in 120 ms, no travel, the text stays still | at once |
| The check after a copy | in 120 ms, stays 1 s | the same |
| A running step, the working dot | 1.6 s a round, opacity 1 to 0.4, ease-in-out | still |
| Change of page (desktop) | none | none |
| Numbers | tabular, changed in place | the same |

Only what is running moves all the time: nothing follows the pointer, nothing
loops when idle. Only position, size and opacity move (and the fill's colour).
Nothing but the running pulse is longer than 260 ms, and one action starts one
movement. The phone's push and sheet are the system's.

## The kinds of raised things and their shadows, 2026-12-20

The owner chose "a border, almost no shadow" for all four themes (owner, 2026-12-20). It replaces what "Raised look" says of shadows
above. Every board here is copied again from desktop canvas version 1797787854-252c, and every phone board from phone
canvas version 1797787385-8a77, so the boards show these shadows and grounds; the boards carry the values as `--cardsh`,
`--liftsh`, `--softsh`, `--pop` and `--menu`.

In words: a card is the ground `lift` with a ring and a slight dark edge below. A control (a button, the chosen pill of a
filter, the selected row) has the same ground and a ring a little stronger than a card's, so it shows on a card of its own
colour; in the dark themes it has no shadow at all. The message field and the question card have a ring and the slight
edge. Only a menu, a popover and a dialog have a spread shadow, on a ground of their own (`menu`). In the dark themes
`lift` is a small step above `sheet`. The token names and the values are these:

`w` is 255,255,255 in dark and 255,240,220 in paper dark; `k` is 20,20,30 in light and 60,40,20 in paper.

| Token | Used for | Dark and paper dark | Light and paper |
|---|---|---|---|
| `lift` (surface) | cards and controls, one opaque ground | dark `#212126`, paper dark `#28231D` | unchanged |
| `menu` (surface, new) | menus, popovers, dialogs | dark `#27272D`, paper dark `#2F2922` | the same as `lift` |
| `card` (shadow, new) | cards and raised blocks that hold other things | `0 0 0 1px rgba(w,.07),0 1px 3px rgba(0,0,0,.25)` | `0 0 0 1px rgba(k,.10),0 1px 2px rgba(k,.05)` |
| `lift` (shadow) | controls: buttons, choices, icon buttons, the chosen part of a segmented control, the selected row | `0 0 0 1px rgba(w,.14)` | `0 0 0 1px rgba(k,.13),0 1px 2px rgba(k,.04)` |
| `soft` | the message field, the question card | `0 0 0 1px rgba(w,.10),0 1px 3px rgba(0,0,0,.25)` | `0 0 0 1px rgba(k,.10),0 1px 3px rgba(k,.05)` |
| `pop` | menus, popovers, dialogs, with the `menu` ground | `0 0 0 1px rgba(w,.12),0 8px 24px rgba(0,0,0,.30)` | `0 0 0 1px rgba(k,.08),0 8px 24px rgba(k,.10)` |

`pri` is unchanged. A theme file may leave out `menu` and `card`: `menu` is then its `lift` surface and `card` its `lift`
shadow. Every menu is on `menu` now, also the ones that were on `sheet` (the More menu, the model menu of a chat, the New
terminal popover, the tray panel). An expanded row of a scheduled task is a card. A row on `menu` that the keyboard or the
choice is on is highlighted with `ink` at 10 % (a row only under the mouse at 6 %), not with `fill`, which is nearly
`menu`'s colour (owner, 2026-12-23).

## The wiki, 2026-12-21

`Wiki`, `WikiDark`, `WikiPaper`, `WikiLinks`, `WikiFind`, `WikiSearch`,
`WikiMissing` and `WikiEmpty` (design commit 13188c11) are built in
`app/wiki.tsx`. The words are the owner's (ADR 0002 D2, 2026-12-21). The book
of the sidebar's Wiki item and the magnifier of the search field and of Find a
note are copied from the boards into `system/assets/icons/` (`book.svg`,
`search.svg`); the book has no marked stroke, as the board draws it.
Differences from the boards:

- A link to a note nobody wrote is in `weak` but keeps the solid underline of
  every link: the reader's text view gives a link one underline style.
- The board's tree is in no order a rule gives (学习, 运营, tools); the app
  lists each folder's notes, then its folders, each in code-point order.

## The message field: the corner line, the skills menu, the jump button

`ComposerExpand`, `ComposerSkills` and `ChatJump` (each in light, `Dark`,
`Paper` and `PaperDark`) are design boards. `ComposerSkills` is built in
`app/skillsmenu.tsx`, `ChatJump` is built, and `ComposerExpand` is built in
`app/messagefield.tsx`, the one part of every message field. Over a tall field
the list "/" and the skills menu are no taller than the room over the card and
scroll inside, which no board draws. `ComposerExpand`
draws the line on the top right corner of the message field that expands it to
half the height of the chat; `ComposerSkills` draws the skills menu and its
list of tool servers; `ChatJump` draws the round button that jumps to the
latest message (the phone's boards are `ios/design/boards/ChatJump*`). The
captions on the boards give the sizes, the colours and the motion.

The names of the jump button are in ADR 0002 D2. "Find a skill", "Nothing
here", "Skills", "Tool servers", "Expand the message box" and "Collapse the
message box" are words the app already has. "Manage skills" and the three
states of a tool server ("On", "Off", "Waiting for you") were approved by the
owner on 2026-12-22 (ADR 0002 D2).

Updated 2026-12-23 (after 261222-w6x7 and three choices of the owner):

- **The bot's page as built.** `BotTopicNew`, `BotTopicMenu`, `BotTopicRename`
  and `BotTopicsAll` are drawn again with the column of the bot's page beside
  the chat: the sidebar holds one row for a bot and no topics, "New topic" is
  only the plus beside Topics, and the All topics page keeps the column.
  `BotTopic`, `BotTopicDark` and `BotTopicsMain` are removed; they drew the
  topics in the sidebar. In `BotColumnMany` the row after three tasks says
  "+2" after a chevron.
- **The sidebar stays as it is.** The owner chose the tinted glass (direction
  C of `SidebarGradient` on the canvas) on 2026-12-22 and withdrew it on
  2026-12-23: the sidebar glass stays 68% `ground` and the Transparency slider
  is unchanged. The boards of the tinted glass, and of a switch and pairs of
  colours for it, are on the canvas only.
- **"Restart to update" is an outlined button** (the owner chose direction E
  on the canvas, 2026-12-23). The row stays above Settings with the same
  words. Its icon is an arrow up in a circle in `ok`; its label is `ok` mixed
  65% into `ink`, weight 500; its fill is `ok` at 14% (24% under the pointer)
  and its line `ok` at 55%, 1.5px. Closed to 72px the icon keeps the fill and
  the line. No new token. The menu bar's menu keeps its plain line. Boards:
  `SidebarUpdateOutlined` in the four themes, with the measured contrast.
  Only the window "On today's sidebar" and the rows "Today" of the table
  apply; the windows on the tinted glass show a sidebar that is not built.

Updated 2026-12-23, three things the owner answered with one "可以" in the
design session:

- **The versions at the bottom of Settings.** `SettingsVersion` (light and
  dark) and `SettingsVersionStates`: at the bottom of the left column of
  Settings one button of two weak lines, 12 on 16, "operad 0.7.2792" and "This
  computer 0.7.2792". Under the pointer `ink` at 5% and the copy icon; after a
  press the check in `ok` for 1.5 seconds, as the task id; not connected, only
  the app's line. A press copies both lines as one text. No new word. The
  phone's board is `ios/design/boards/SettingsVersion`.
- **The first start while it loads.** `FirstOpenBusy` (light and dark): after
  Yes the dialog stays, Yes shows the pulsing dot the app already has and No is
  disabled, until Get started can be shown. The canvas also holds a second way
  (Get started shown at once with every agent "Checking"); the first is taken
  here by the design session's reading of the owner's one-word answer to a
  question of two ways, so the owner may still correct it.
- **Open a task's folder in an editor** (desktop only). `TaskEditor` (light
  and dark) and `TaskEditorStates`: a round icon button of 30 on the opened
  task's bar, left of More actions, with the app's own tooltip. It is not
  drawn when the folder is not on this Mac or is gone, and it works while an
  agent works in the folder. `SettingsEditor` (light and dark) and
  `SettingsEditorNone`: a page "Editor" at the end of the column of Settings
  with the editors found on this Mac as a list of one choice and a button for
  another app; with no editor chosen a press on the task's button opens this
  page. The board draws the tooltip's ground as the menu's; the app follows
  nsh there. Words, approved in English by the owner on 2026-12-23: "Open in
  editor", "Editor", "A task's folder opens in this app." and "Other app…".
  In Chinese: 在编辑器中打开, 编辑器, 任务的文件夹会在这个应用中打开。 and
  其他应用… (the last three approved by the owner later on 2026-12-23).

Updated 2026-12-23: **the list of commands** (the owner's wish, approved as
drawn). `Commands`, `CommandsFilter`, `CommandsWiki` and `CommandsNone`, light
and dark. Control+Shift+P and Shift+Command+P open it over any page; the hint
in the field reads ⇧⌘P. It is the panel of `WikiFind` with no title: one
field, rows of 36 below, arrows, Return and Esc.

- Just opened it lists Search the wiki, Find a note (with ⌘P), then Inbox,
  Tasks, Terminal, Wiki and Settings, then New bot.
- Typing filters the commands and also finds, by name, a project (its row
  opens the project's tasks), a
  bot's main chat and its topics, and tasks by title or id. The groups are
  parted by a line and have no heading. A topic's row says its bot beside the
  title; a bot's main chat is the bot's name with "Main" beside it (not drawn);
  a task's row has the state icon of Tasks, the project and the id, open tasks
  before ended ones. After a few rows of a kind comes the chevron and "+N" row
  of the bot's column.
- Search the wiki turns the same field into the search of the notes' text;
  Return opens the note, and Backspace in the empty field goes back to the
  commands.
- Nothing in it changes or ends something. It brings no new word; the
  dialog's accessible name is "operad".

Updated 2026-12-23: **a project has no chat of its own** (the owner's
decision; boards and words approved the same day). A bot is where a person
talks about a project. The board `Project`, which drew a project's chat, is
removed. The "New bot" card of `Setup` is out of date.

- `ProjectTasks`, `ProjectTasksEmpty` (light and dark) and `ProjectNoBot`: a
  project opens on its tasks. It is the Tasks page of one project: the
  project's name as the title, the groups Pending, Working and Queued, the
  same rows, and the pills Active, Done and Closed. With no task yet: "No task
  yet", the line "Tasks are opened by your bots. Ask one to open the first
  task." and the button below it.
- `ProjectAsk` and `ProjectAskChat` (light and dark): one button left of the
  pills. With one bot it reads "Ask" and the bot's name; with several, "Ask a
  bot" with a menu of the bots; with none there is no button, and an empty
  project says "Tasks are opened by your bots. Make a bot first." above "New
  bot". A press opens the bot's Main chat with "About" and the project's name,
  a colon and a space in the message field, the cursor after it. Nothing is
  sent.
- `SetupBot`, `SetupBotDark`, `SetupBotZh`: the first run makes the first
  bot on the page of the agents. The "New bot" card holds Name, filled with
  "Assistant", and Agent, filled with the first agent that is logged in, and
  the button "Create". With no agent ready the card is as `SetupNone` draws
  it.
- `FirstBotChat`, `FirstBotChatDark`, `FirstBotChatAdd`: the bot's chat opens
  after Create. Before the first message Main's line reads "No message yet"
  and the chat shows the bot's name with "is ready", the line "Write to it
  below, or start with one of these." and three rows: "Make something new"
  ("Say what you want. No code needed."), "Add a project" ("Give it a folder.
  It opens tasks there and follows them.") and "Do something on a schedule"
  ("Every morning, a summary of what was merged."). A press puts the start of
  a message in the field and sends nothing: "I want to make ", "Add the
  project in the folder ", "Every morning at 9, ". The rows go with the first
  message.
- In Chinese: 问 and the bot's name, 问 Bot, 关于 and the project's name with
  a full-width colon, 还没有任务, 任务由你的 Bot 来开。让其中一个开第一个任务。,
  任务由你的 Bot 来开。请先新建一个 Bot。, 助手, 还没有消息, the bot's name and
  已就绪, 在下面给它写消息，或者从这几项开始。, 做个新东西 (说说你想要什么，
  不需要懂代码。, 我想做一个), 添加一个项目 (给它一个文件夹。它会在那里开任务
  并跟进。, 添加这个文件夹里的项目：), 定时做一件事 (每天早上，总结合并了什么。,
  每天早上 9 点，).
- The phone's boards are `ios/design/boards/PhoneProject*` and
  `PhoneFirstChat*`.

As built (`app/pages.tsx`, the question card at the foot): no board draws a long question. The card's title and rows take
at most 35% of the window's height, shared among the cards where several are stacked, and scroll inside; the choices and
the answer field stay below. A shorter text is as tall as what it says.

As built (`app/pages.tsx`, `app/askbutton.tsx`): the pill Scheduled stands beside the three where the server lists
scheduled tasks, as on Tasks. The board draws no such pill there; the owner keeps it (2026-12-23).

Pixel rooms and pixel bot pictures (owner, 2026-12-24; a first version, each behind its own switch in Settings).
`PixelGameRooms` and `PixelGameRoomsDark`: a page Projects with a room for each project, its name on a sign on the
wall. `PixelGameProject` and `PixelGameProjectDark`: a project's page with its room above the tasks. `PixelGameApp`
and `PixelGameAppDark`: a bot's head in the sidebar and its upper body in the chat's title. What a room says, the
pictures, their sizes and places, the switches' words and where the pictures come from are in
`desktop/design/pixel/README.md`.
