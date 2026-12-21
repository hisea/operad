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

### Steps left for the owner

No tracked file outside `docs/backlog/`, `docs/research/` and `MUTATIONS.md`
carries the working name, and `test/scripts/working-name.test.ts` keeps it so.
It runs with the server suite: a change to documents or design boards alone
does not run it in `scripts/verify.sh`. What is left is outside the repository.

1. **GitHub repository.** Rename it on GitHub, then point the clone at it:
   `git remote set-url origin <new address>`.
2. **Folder.** First let running tasks end. Then run
   `bun bin/operad.ts serve uninstall` (the installed service holds the path of
   `bin/operad.ts`; with no service, `serve stop`). Rename the folder, then:
   - run `git worktree repair <new path of each worktree>` from the new folder,
     for the worktrees under `.operad-worktrees/` and any elsewhere;
   - change the project's `path` in `~/.operad/projects.json`, then run
     `bun bin/operad.ts serve install` from the new folder;
   - before `serve install`, move the paths the store holds: the `folder` of
     every chat under the old path (the project chat and the task chats) and
     the `path` of every kept worktree. No command does this, and a chat
     cannot be opened again under the same id, so it is a task of its own,
     done with the server stopped and `~/.operad/` copied first. Without it
     the project chat's agent keeps being started in the old folder; a task's
     chat gets the new path only when the server next runs that task, and a
     kept worktree is no longer counted;
   - change the folder of any bot that works in the old path, in the bot's
     settings (the bot's chat follows them);
   - link the lead skill again (`~/.claude/skills/lead` points at the old
     path), as `docs/dogfood.md` says;
   - know what is filed by the folder's path and stays behind: the store's
     check records, check runs, command runs and flaky test history
     (`src/projects/state.ts`, `exec-record.ts`, `flaky.ts`), and the agent
     programs' own saved sessions and per-folder settings (Claude Code's are
     under `~/.claude/`).
3. **Project id.** It is the key in `~/.operad/projects.json`, not the `name`
   in `.operad/project.json` (already `operad`, and it stays). If the key is
   already `operad`, there is nothing to do. If it is `operad-next`, do not
   just change the key: the store keys these by it, and there is no command
   that moves them:
   - every task's owner id (the tasks would no longer be listed);
   - every task's opener id that is `project-<id>` or `<id>-lead`, and the
     same session id as the sender of task and chat messages (or the opener
     may no longer answer or accept its task, its replies read as another
     session's, and reports go to the old id);
   - the `project` field of kept worktrees;
   - the project's chat and its history, `project-<id>`;
   - the tokens' project lists, and the sessions `project-<id>` and
     `<id>-lead`;
   - the log folder `~/.operad/logs/<id>/`.

   Moving them is a task of its own, done before the key changes, with the
   server stopped and `~/.operad/` copied first. Make the tokens again
   afterwards.
4. **MCP server name in the person's Claude settings.** After the folder is
   renamed (an entry kept for one folder is filed by that folder's path), find
   the entry with `claude mcp get operad-next`, remove it with
   `claude mcp remove operad-next`, and add it as `operad` with a token, as
   `docs/dogfood.md` says. The tools' names change from `mcp__operad-next__*`
   to `mcp__operad__*`: change any permission rule or hook that names them.
