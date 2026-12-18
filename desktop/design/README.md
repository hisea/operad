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
