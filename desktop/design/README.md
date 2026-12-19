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
change is not copied into `system/` yet.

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
