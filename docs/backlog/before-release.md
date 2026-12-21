# Before the release

Things that must be done before the rewrite is released. The owner decides when.

## The name goes back to "operad" (owner, 2026-12-18)

"operad-next" is the rewrite's working name only. Before the release everything
that carries it is changed back to "operad":

- the repository and its folder, and the project id in `.operad/project.json`
  and `.operad/dev.json`;
- the home folder `~/.operad-next/` and the port 8766, which exist only so the
  rewrite can run beside the old operad on one machine: the released server
  uses `~/.operad/` and the old port. The old home is not read and not
  migrated (owner, 2026-12-18): it is renamed to a backup beside it (for
  example `~/.operad.backup-<date>`), and the released server writes a new
  `~/.operad/` from nothing. Nothing in the backup is changed or deleted;
  the old server must be stopped and its services removed first;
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

Done on 2026-12-20 (owner decision): the default home is `~/.operad`, and the
name is changed in code, docs, tests and the design boards' sample names. Not
done there: the repository folder, the GitHub repository and the Claude MCP
server name. `serve` and `doctor` refuse a folder with the earlier operad's
layout.
