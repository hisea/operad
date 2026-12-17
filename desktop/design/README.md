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
  sizes and words. Plain names are the light theme; `InboxDark` and
  `InboxPaper` show the other themes on one page.

The words on the boards that are not in ADR 0002 D2 are not approved yet: the
owner reviews them after the pages are built.
