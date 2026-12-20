# The iPhone app's design

The boards in `boards/` are the iPhone design at 390×844, copied from canvas
version 1797698983-0388 on 2026-12-19. They use the desktop's design system
(`desktop/design/system/`: tokens, components and words) and differ from the
desktop only where this file says so. The owner approved the direction (lighter
blocks, hairlines) and its words (ADR 0002 D2, 2026-12-18), and on 2026-12-19
the desktop's raised look for the phone, with plain lists.

Boards: Main (the Inbox), Task (a question docked at the foot), TaskPending,
TaskSteps (an agent's steps opened), Tasks, Projects, Project (Chat and Tasks as
text tabs), Bots, Bot, InboxEmpty, InboxOff ("Reconnecting…" with a hollow
dot), Settings (the theme, four swatches), Pair; the Inbox and Task again in
dark, paper and paper dark.

Where the phone differs from the desktop:

- **Frame.** Five tabs at the bottom, on the system's translucent material:
  Inbox, Bots, Projects, Tasks, Settings (owner, 2026-12-20; Bots stood
  after Projects before). Projects' icon is `stack`.
  List pages and opened pages are all on `sheet`. The phone has no selected
  row.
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
- **The message field.** Add a file, the text and the send button only; the
  desktop's model menu, context ring and waiting messages are not drawn for
  the phone.
- **A pending task.** Run checks again and Done are two buttons above the
  message field; Close is in the More menu.
- **The Tasks filter.** The desktop's pill tabs in a `well` track, with a
  track radius of 25 and 44px buttons of radius 22; the active one is raised. There are three:
  Active, Done, Closed (owner, 2026-12-19); "Active" is first and is the
  default, and holds the Pending, Working and Queued groups.
- **Theme.** Chosen in Settings from the four themes; there is no choice to
  follow the system.
- **Not on the phone:** the Terminal page.
