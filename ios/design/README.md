# The iPhone app's design

The boards in `boards/` are the iPhone design at 390×844, copied from canvas
version 1797566066-d696 on 2026-12-18. They use the desktop's design system
(`desktop/design/system/`: tokens, components and words) and differ from the
desktop only where this file says so. The owner approved the direction (lighter
blocks, hairlines) and its words (ADR 0002 D2, 2026-12-18).

Boards: Main (the Inbox), Task (a question docked at the foot), TaskPending,
TaskSteps (an agent's steps opened), Tasks, Projects, Project (Chat and Tasks as
text tabs), Bots, Bot, InboxEmpty, InboxOff ("Reconnecting…" with a hollow
dot), Settings (the theme, four swatches), Pair; the Inbox and Task again in
dark, paper and paper dark.

Where the phone differs from the desktop:

- **Frame.** Five tabs at the bottom, on the system's translucent material.
  List pages and opened pages are all on `sheet`. Rows are divided by 1px
  `edge` lines; the phone has no selected row.
- **Type.** Sizes 12, 14, 16, 17 and 24 only. Reading text is 16px; a page
  title is 24px.
- **Targets.** Every target is at least 44px; buttons and fields are 52px
  tall; text tabs at least 44px wide.
- **Radii.** 16px for every free-standing block and control (the message
  field, buttons, fields, the person's message, the question block, a refused
  call, the camera frame); 12px for the send button inside the message field;
  8px for options and the answer field inside the question block and
  for theme swatches.
- **Buttons.** A secondary button is a 1px `edge` outline with no fill. A page
  has one filled primary (Done, Answer or Pair). The send button is `fill` with
  a `weak` arrow while the field is empty and turns `pri` when it has text.
- **A pending task.** Run checks again and Done are two buttons above the
  message field; Close is in the More menu.
- **The Tasks filter.** The desktop's pill tabs in an outlined track, with a
  track radius of 25 and 44px buttons of radius 22. "Active" is first and is
  the default (canvas version 1797569155-b93a).
- **Theme.** Chosen in Settings from the four themes; there is no choice to
  follow the system.
- **Not on the phone:** the Terminal page.
