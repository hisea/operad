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

Updated 2026-12-17 (design system 1797549768-39f9, boards 1797549766-1e27)
after the owner's first look at the nsh app: TaskPending, TaskClose,
TaskReview and InboxRail are new, and so is the Transcript component. Three
tones: the sidebar on `ground`, the list on `panel`, the open thing on
`sheet`, list and open thing in one frame. The sidebar closes to 72px. Each
theme has its own 16 terminal colours. Nested corners, no text under 12px, focusable rows and the connection dot's two shapes come from a later interface review.
