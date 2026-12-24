# The iPhone app's design

The boards in `boards/` are the iPhone design at 390×844, copied from canvas
version 1797698983-0388 on 2026-12-19. They use the desktop's design system
(`desktop/design/system/`: tokens, components and words) and differ from the
desktop only where this file says so. The owner approved the direction (lighter
blocks, hairlines) and its words (ADR 0002 D2, 2026-12-18), and on 2026-12-19
the desktop's raised look for the phone, with plain lists.

Boards: Main (the Inbox), Task (a question docked at the foot), TaskPending,
TaskSteps (an agent's steps opened), Tasks, Projects, Bots, Bot, InboxEmpty,
InboxOff ("Reconnecting…" with a hollow dot), Settings (the theme, four
swatches), Pair; the Inbox and Task again in dark, paper and paper dark.

Where the phone differs from the desktop:

- **Frame.** Five tabs at the bottom, on the system's translucent material:
  Inbox, Tasks, Bots, Projects, Settings (owner, 2026-12-22). Projects' icon
  is `stack`.
  List pages and opened pages are all on `sheet`. The phone has no selected
  row.
- **The top bar** of an opened page (261221-s2sk; where this differs from the
  boards, which lay the title between the two buttons, this wins): the title is
  centred on the screen, as in iOS's own navigation bars. A long title takes the
  back label's room first, down to the arrow alone, then ends in an ellipsis.
- **Lists.** Inbox, Tasks, Projects and Bots are plain lists: no ground under
  a group, a hairline (`ink` at 9%) between rows that runs from the left edge
  of the row's content to its right edge, the same margin on both sides. A
  group has a 16px/600 heading with its count; on Tasks it stays at
  the top while its rows scroll (owner, 2026-12-19; a board cannot show it). Settings keeps blocks: a group is a `well` of radius 20 with a
  hairline between rows that starts at the row's text.
- **State icons.** An Inbox row and a Tasks row start with the desktop's 16px
  state icon. A Tasks row has no step bar: the icon and the second line say
  the state. An Inbox row keeps the bar under its text, and its second and
  third lines start where the title starts.
- The merging icon comes from the old operad's integrating one (owner,
  2026-12-19); no board draws it. The phone uses the same icons.
- **Type.** Sizes 12, 14, 16 and 26 only. Reading text is 16px; a page title
  is 26px.
- **Targets.** Every target is at least 44px; buttons and fields are 52px
  tall; text tabs at least 44px wide.
- **Radii.** The message field is a full pill (26px at 52px tall); 20px for
  the question card and the card of facts; 16px
  for the person's message, a refused call, fields and the camera frame; 12px
  for options inside the question card; 8px for theme swatches. Buttons and
  the answer field are pills; icon buttons and the send button are round.
- **Raised surfaces.** As on the desktop (`--lift` with `--liftsh`): the
  message field, the question card, the card of Checks, Review and After it,
  a secondary button, and the active filter. The primary button has the
  desktop's highlight (`--prish`).
- **Wells.** `--well` is the ground of the Tasks filter, the selected option
  of a question, the answer field, the fields on Pair, the send button while
  the field is empty, and a Settings group.
- **Buttons.** A page has one filled primary (Done, Answer or Pair). The send
  button is `well` with a `weak` arrow while the field is empty and turns
  `pri` when it has text.
- **The message field.** The boards draw Add a file, the text and the send
  button only. A task's chat keeps that. A bot's chat has files,
  Stop, waiting messages and the context ring too (the sections below).
- **A pending task.** Run checks again and Done are two buttons above the
  message field; Close is in the More menu.
- **The Tasks filter.** The desktop's pill tabs in a `well` track, with a
  track radius of 24 (2 around its buttons) and 44px buttons of radius 22; the active one is raised. There are three:
  Active, Done, Closed (owner, 2026-12-19); "Active" is first and is the
  default, and holds the Pending, Working and Queued groups.
  Gaps (261221-y2et; where this differs from the board, this wins): 10 under the page's title; 12 from the track to
  the first group heading, row or empty line.
- **Theme.** Chosen in Settings from the four themes; there is no choice to
  follow the system.
- **Not on the phone:** the Terminal page.

## Added without a board (261220-6amv, 2026-12-20; the owner has not seen it)

No board shows files, Stop or waiting messages on the phone: the board of the message field is the add button, the
text and the send button only. The desktop's `Composer` is followed in the phone's own measures, with the desktop's
words (no new word):

- **Where.** A bot's chat only; a task's chat keeps the field the boards draw. The foot of a bot's
  chat is the strip of waiting messages, then the field.
- **The field.** A raised pill 52 tall: Add a file (`plus`), Add a picture (`clip`), the text, and the send button
  (44, round). While files are in it the field is a card of radius 20 with the chips above the row. A chip is 44
  tall (`fill`, radius 12) with a 32px picture or file mark, the name (14/500), the second line (12: `uploading…`,
  the size, or why it cannot be sent, in `err`) and a Remove button 44 across. Send is off while a file uploads.
  Stop is the send button's place while a reply runs and nothing is written: round, 44, `pri`, with a 10px square.
- **Waiting messages.** A strip 12px in on each side, radius 16 on its top corners, on `fill`: a line that counts
  them (12) and says when they are sent, and a row 44 tall for each: its text (14, one line) and Edit, Withdraw and
  Send, each 44 tall. Edit turns the row into a field with Save and Cancel; Return and Save do nothing while an input
  method composes.
- **Pictures.** The system's photo picker (`Picker.pickImages`) and its document picker (`Picker.pickFiles`, up to
  25 MB each, ten at a time) are both there, so both are drawn. The design has no icon for a photo and no word
  for "Add a picture": the second button uses the paperclip and the word "Add a file" until the owner gives both.
- **The model sheet and the commands** came with the boards of 2026-12-21; see "A bot's chat controls" below.


## Settings, the id in a row and the menu (261220-x8zf, 2026-12-20; where this text and the board differ, this text wins)

- **Three left edges in Settings.** 12: the wells and the row of theme swatches, on both sides. 20: the page's title
  and the group headings. 32: the text of the rows, the dot of a state row, and the caption under the node's group
  (the caption's right margin is 32 too). The swatches stood at 16 and the caption at 28 before.
- **Hairline.** In a well it starts and ends at the text's edges (32 from each side of the screen, `mx-4` inside the
  well). The lists' hairline (a border under a row) is unchanged.
- **Gaps.** 8 between a heading and what is under it, a well or the swatches alike; 28 between groups. `GroupHeading`
  (shared with Inbox, Tasks and the lists) has a `below` class for it: Settings gives `mb-2`, the other pages keep
  their 2 under it, as their rows have their own padding. The heading's left edge (20) and size are the same on every page.
- **The node's state** has the dot of "Connected" (7, gap 10): `ok` while it runs, hollow `weak` while it is stopped,
  `warn` while it needs a login. "Log out" is there while the node runs and while a login is kept: the app marks it (`tailnet.login`) once the node has run and clears the mark with Log out, so a phone that never logged in has none.
- **Fonts** (the desktop's words and steps: Fonts, Size, Smaller, Larger, Follow the system). One row: Size, a
  smaller "A" button, the size in percent (or "Follow the system"), a larger "A" button; each button at least 44 by
  44, dimmed (45 %) and off at its end. The steps are the desktop's, 90, 100, 110, 125 (`SCALES`), and `textScale` is
  the factor given to `setFontScale`. Until a size is chosen the app follows the iPhone's text size, which is not
  the same as 100 %; a button starts from the step next to what is shown (100 while the iPhone's is followed). Once
  a size is chosen a second row, "Follow the system", goes back. It is kept under `scale` in the phone's storage and
  read before the first page is drawn; a value that is not one of the steps counts as following the system.
  nsh scales line heights in px with the text, so `leading-[22px]` grows with it; rows use `min-h`.
- **The id in a row of a task** (the Inbox's items, Working, Tasks and a project's Tasks): the last text line of the
  row, the id whole in the app's id pill (mono 12, radius 5, a 6 % tint of `ink`, text `mid`, at least 20 tall),
  4 below the line above it (in the Inbox above the step bars), its left edge on the left edge of the row's text.
  It is only shown: a press on the row, the pill too, opens the task; copying stays on the task's page. A row's
  accessible name is its title and its id. A question of a bot is no task and has none.
- **Reviews.** A running review (`reviewOf`) is not a row of its own anywhere: the Inbox's Working group and its count
  use `taskListRows`, as Tasks and a project's Tasks do.
- **The menu of the three dots** is a popover (`presentation="popover"`): 4 below the button, its right edge on the
  button's, 4 from the edges of the safe area at most. The popup itself carries the look (`popupClass`, `popupStyle`), so its
  shadow is not cut: the `menu` ground (owner, 2026-12-20: this replaces the lead's earlier choice of `lift`; the desktop's menus take it too), radius 16 and the `pop` shadow,
  rows at least 44 tall. Every menu of the phone names its presentation: "auto" is a bottom sheet on a phone. The names under
  the theme swatches are centred, also when one breaks into two lines.

## The steps of a task, 2026-12-20

`TaskChain`, `TaskChainCheck`, `TaskChainReview` and `TaskChainMany`, copied
from canvas version 1797778296-1e90; approved by the owner.

- A task with a chain has its steps as a row of text tabs fixed under the bar,
  text tabs of 44px: 44px high, 15px, 24px between
  them, a hairline below. A tap changes what is below. The code step is the
  chat, which keeps its place.
- A step that ran more than once has its count after the name. The earlier runs
  are rows at the end of the step's content.
- Many tabs scroll sideways in one line, with the shown one in view and a fade
  of 28px at an edge that hides some. A name is cut with an ellipsis at 132px;
  the whole name heads the step's content.

Built (261220-2hgf): the tabs are `StepTabs` in `ios/app/steps.tsx`; what is chosen and shown is `desktop/src/logic/phonesteps.ts`.
The result of a review with findings says how many: "1 finding", "2 findings" (1 个问题, 2 个问题), the desktop's own words. A
tab's text is 15; the fade is the native one of `fadingEdgeLength` (28), shown only at an edge that hides tabs.

## The kinds of raised things and their shadows, 2026-12-20

The owner chose "a border, almost no shadow" for all four themes (owner,
2026-12-20). The phone takes the desktop's themes, so the values are the desktop's (`desktop/design/README.md`). On the
phone: a card (the task's card of facts) has `card`; the message field and the question card have `soft`; a control (the
chosen filter, a button) has `lift`; the menu of the three dots lies on `menu` with `pop`.

The values (`w` is 255,255,255 in dark and 255,240,220 in paper dark; `k` is 20,20,30 in light and 60,40,20 in paper):

| Token | Dark and paper dark | Light and paper |
|---|---|---|
| `lift` (surface) | dark `#212126`, paper dark `#28231D` | unchanged |
| `menu` (surface) | dark `#27272D`, paper dark `#2F2922` | the same as `lift` |
| `card` | `0 0 0 1px rgba(w,.07),0 1px 3px rgba(0,0,0,.25)` | `0 0 0 1px rgba(k,.10),0 1px 2px rgba(k,.05)` |
| `lift` (shadow) | `0 0 0 1px rgba(w,.14)` | `0 0 0 1px rgba(k,.13),0 1px 2px rgba(k,.04)` |
| `soft` | `0 0 0 1px rgba(w,.10),0 1px 3px rgba(0,0,0,.25)` | `0 0 0 1px rgba(k,.10),0 1px 3px rgba(k,.05)` |
| `pop` | `0 0 0 1px rgba(w,.12),0 8px 24px rgba(0,0,0,.30)` | `0 0 0 1px rgba(k,.08),0 8px 24px rgba(k,.10)` |

## A bot's topics (261220-n8mf, 2026-12-20)

`PhoneBotList` (in place of `BotTopics`, removed 2026-12-23; its row after three tasks says "+2" after a chevron), `BotTopic`, `BotTopicMenu`, `BotTopicNew` and `BotTopicsClosed`; built in
`ios/app/botpage.tsx` and `ios/app/topics.tsx`. What a row says and the order are `desktop/src/logic/botpage.ts`,
shared with the desktop. Where the boards draw nothing:

- **Rename** is the same bottom sheet as "⋯" with a text field and Cancel and Save.
- **"New topic"** is the plus of the bot's page. The "⋯" of the bot's chat (Main) has it only where the server cannot give the page.
- **A day before today** is its weekday, then its date: the board's "Yesterday" is a word the app does not have.
- **A server that cannot give the bot's page** gives the bot's chat.

## A bot's chat controls and the task chips (261221-qa58, 2026-12-21)

`BotChat`, `BotChatControls`, `BotContext75`, `BotContext90`, `BotReview`, `BotSettingsAccess`. Built in
`ios/app/chatmenu.tsx` and `ios/app/botfield.tsx`. Where the boards draw nothing, or draw what the app has no
approved word or no server call for:

- **The ring** stands beside the add buttons and opens the sheet. It is `now`, and `warn` when nearly used up. Without
  numbers the button shows a chevron; without settings from the server the ring is only shown. Its name is "Model,
  Effort, Access" (the board's "Model, effort and access" is not a word of the app). The phone's field shows no model
  name, as the board draws none.
- **The sheet's lists** (no board draws Model or Effort): the radio rows of `BotSettingsAccess` under a back row, with
  the desktop's groups and its "Search models". "For this chat only" is not drawn: the words are not approved.
- **The commands** are the card of `BotReview` with the desktop's four (`/model`, `/effort`, `/new`, `/reflect`); `/review`
  is not a command. The first is marked, and Return or Send runs it.
- **The add buttons** stay two (files and photos); the board draws one paperclip.
- **Not built:** the hints at 75 and 90 percent ("Save memory"), whose words are not approved.
- **New chat** is the desktop's line where a new session begins (no phone board).
- **A task's id in a chat's text** is the desktop's chip (`desktop/app/taskchip.tsx`, `touch`; no phone board): a tap
  anywhere on it opens the task, a long press copies the id, and for a second the check stands in the steps' place and
  "Copied" in the id's. A text with a chip in it cannot be selected on the phone: a held finger would select the text
  before the chip hears the hold. A reply keeps its copy button.

## The wiki (261221-d37f, 2026-12-21)

`BotsWiki`, `Wiki`, `WikiFolder`, `WikiNote`, `WikiLinks`, `WikiSearch` and `WikiMissing`; built in `ios/app/wiki.tsx`.
Where the app differs from the boards, or they draw nothing:

- **One field** finds a note by its name and searches the text. The best five names come first, then the notes whose
  text matched, then the other names; a note found by name only has no piece of text. A note's search button opens the
  first page with the field focused.
- **Folders** are in code-point order, as on the desktop (`tools` before `学习`).
- **Empty, gone, refused.** An empty wiki is the desktop's two lines in the middle of the page; a note the server no
  longer has says "There is no note named X"; a search that finds nothing says "Nothing here"; a refusal is the
  server's line with "Try again".
- **A note's tags** are not shown, as no board draws them.
- **Images** are their description, or their file's name; a diagram is its source in a code block; neither is fetched.
- **A link to a note nobody wrote** is `weak` and underlined like the others, not dashed.
- **Web links** open outside the app, https only, as in a chat.


## A bot's settings: Memory (261222-uz9r, 2026-12-22)

Built in `ios/app/botsettings.tsx`, opened with "Settings" from the "⋯" of a bot's own chat. No board draws a bot's settings
with only this section, nor Dreaming:

- **Reflect automatically** is drawn as `BotMemory` draws it: the switch in a well, its line under the well. "Reflect now"
  stands under the line.
- **Dreaming** follows those rows: its switch, its line and "Dream now". A refusal stands under its own row.
- **Not built:** the files, topics and backups of `BotMemory`, and the other rows of `BotSettings`; they are on the desktop
  or have no page yet.

## Language in Settings (261223-2mba, 2026-12-23)

No phone board draws the language choice. Settings gets a **Language** group above **Theme**, as on the desktop
(Language, Theme, Fonts, Tailnet), with the desktop's words and order: Follow the system, English, 简体中文. It is a
`well` of radius 20 with the same 52px rows and a hairline between them that starts at the texts, and the chosen row has
the check of `now` that the desktop's Language board draws. The choice is kept on the phone; a missing or unknown value
counts as following the system.

## The versions at the bottom of Settings (2026-12-23)

`SettingsVersion`: under Unpair, centred, one button of two weak lines, 12 on 16 and at least 44 high: "operad 0.7.2790"
and "This computer 0.7.2792". A press copies both lines as one text. No new word. The desktop's boards are
`desktop/design/boards/SettingsVersion*`.

## A project has no chat of its own (2026-12-23)

The owner's decision; boards and words approved the same day. The board `Project`, which drew a project's chat beside
its tasks, is removed. The words and their Chinese are in `desktop/design/README.md`.

`PhoneProject` and `PhoneProjectDark`, five phones each: a project opens on its tasks, as Tasks draws them, with the
pills Active, Done and Closed. A bot button at the top right asks a bot about the project; with several bots a sheet
"Ask a bot" lists them. The bot's Main chat then opens with "About", the project's name, a colon and a space in the
message field, and nothing is sent. A project with no task says "No task yet" with one line and the button "Ask" and the
bot's name, or "New bot" when there is no bot.

`PhoneFirstChat` and `PhoneFirstChatDark`: before its first message a bot's chat shows the bot's name with "is ready",
one line and the three rows of the desktop's `FirstBotChat`; a press puts the start of a message in the field. The
phone has no step that makes the first bot: that is on the computer's first run.

As built (`ios/app/project.tsx`): the pill Scheduled stands beside the three where the server lists scheduled tasks, as
on Tasks. The board draws no such pill there; the owner keeps it (2026-12-23). With no bot the empty page's button is "New bot"; it opens `ios/app/botnew.tsx`, built from the board `BotNew`
(light only; dark is the theme's tokens). No board draws the sheets its rows open: they are the radio rows of the chat
controls' sheet, a field for the folder and for a typed model, and the desktop's skill list. The way in that `BotsNew`
draws on the Bots list is not built.

`PhonePixelGame` and `PhonePixelGameDark` (owner, 2026-12-24): a bot's pixel picture,
its upper body at 24 by 26 pt, in the list of bots and beside a chat's title. Not in the first version: the phone gets
neither the pictures nor the rooms yet, and the boards are kept for later. The pictures are described in
`desktop/design/pixel/README.md`.
