# Before the release

Things that must be done before the rewrite is released. The owner decides when.

## The name goes back to "operad" (owner, 2026-12-18)

"operad-next" is the rewrite's working name only. Before the release everything
that carries it is changed back to "operad":

- the repository and its folder, and the project id in `.operad/project.json`
  and `.operad/dev.json`;
- the home folder `~/.operad-next/` and the port 8766, which exist only so the
  rewrite can run beside the old operad on one machine: the released server
  uses `~/.operad/` and the old port, and a person's data in the old home is
  read or moved, never overwritten (needs its own design);
- the service names the desktop app installs and looks for
  (`desktop/src/logic/service.ts`), the app's own name and identifiers, the
  iPhone app's;
- the MCP server name `operad-next` in the lead's settings and in
  `skills/lead/SKILL.md`;
- the briefs under `.operad/brief/`, `docs/dogfood.md`, the READMEs;
- examples in tests and on the design boards that show the project name
  (harmless, changed for tidiness).

About 80 places on 2026-12-18 (`git grep -c operad-next`). Do it as one task
with a test that fails when the working name appears outside `docs/backlog/`,
`docs/research/` and `MUTATIONS.md`.
