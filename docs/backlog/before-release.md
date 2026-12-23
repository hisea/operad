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
name is changed in code, docs, tests and the design boards' sample names. `serve`
and `doctor` refuse a folder with the earlier operad's layout.

Done on 2026-12-22 (owner decision, task 261222-yaqr): the names with a dot. The
server's service is `io.operad.server` (was `io.operad.next`), the worker node's
`io.operad.node` (was `io.operad.next.node`), the iPhone app's id and keychain
service `io.operad.ios` (was `io.operad.ios.next`).

- `serve install`, `serve uninstall` and `node join` remove the service of the
  earlier name before they install. On Linux its drop-in folder moves to the new
  name. The desktop app moves a service it installed by itself at its next start.
- A worker node moves by itself when it takes this version. When it cannot, it
  stays on the old service and its log prints the command:
  `<bun> <node folder>/current/bin/operad.ts node join <server> --dir <node folder>`.
- A server from source keeps the old service until `serve install` is run once.
- The iPhone app is a new app to iOS: it is signed with a profile for
  `io.operad.ios`, installed and paired again.

What still carries an old name, and why: `src/cli/earlier-names.ts` (the way
over) and `src/platform/home-paths.ts` with its two tests (`.operad-next`: rows
stored before 2026-12-21 hold absolute paths under it). The way over can be
removed once no machine has a service of the earlier name.

Not done: the repository folder, the GitHub repository and the Claude MCP server
name (below).

### Steps left for the owner

No tracked file outside `docs/backlog/`, `docs/research/` and `MUTATIONS.md`
carries the working name or the earlier ids, but those listed above, and `test/scripts/working-name.test.ts` keeps it so.
It runs with the server suite: a change to documents or design boards alone
does not run it in `scripts/verify.sh`. What is left is outside the repository.

1. **GitHub repository.** Rename it on GitHub, then point the clone at it:
   `git remote set-url origin <new address>`.
2. **Folder and project id, with one command.** The project id is the key in
   `~/.operad/projects.json`, not the `name` in `.operad/project.json`
   (already `operad`, and it stays). The store and the home keep both the id
   and the folder's path in many places (tasks' owners and openers, the
   senders of task and chat messages, the project's chat `project-<id>` and
   its history, the folders of chats and kept work trees, the tokens and the
   sessions `project-<id>` and `<id>-lead`, check records, check runs, command
   runs and flaky test history, the log folder `logs/<id>/`, the project
   chat's attachments folder, `desktop-updates.json`, the folders of bots,
   what names the project in `worker-nodes.json`). `operad serve rename-project`
   moves all of them (`src/cli/rename-project.ts`):
   - first let running tasks end; then `bun bin/operad.ts serve uninstall` (the
     installed service holds the path of `bin/operad.ts`; with no service,
     `serve stop`). The command refuses while a server runs;
   - with the old folder still in place, run
     `bun bin/operad.ts serve rename-project operad-next operad --path ~/Code/operad`
     (the earlier operad at `~/Code/operad` is renamed `~/Code/operad-old`
     first). It copies `store.sqlite` beside it first and prints the copy's
     path, then moves everything in one store transaction and the files of the
     home, and prints what it changed, a count for each kind. A second run
     changes nothing. With the key already `operad`, give the same id twice
     to move only the folder:
     `serve rename-project operad operad --path ~/Code/operad`;
   - it does not rename the folder, git's work trees, the GitHub remote, the
     lead skill's link or Claude's MCP settings. It prints those steps at the
     end: `mv` the folder, `git worktree repair <new folder>/.operad-worktrees/*`
     from the new folder (and any work tree elsewhere), link
     `~/.claude/skills/lead` again, make a token
     (`serve token --project operad`), `claude mcp remove` the old name and add
     `operad`, and `serve install` from the new folder;
   - it leaves what the agent programs keep themselves: their saved sessions
     and per-folder settings (Claude Code's under `~/.claude/`), files waiting
     to be sent in the project chat (they expire), and the records of past
     requests to add or remove a project. A chat whose agent session was saved in the old folder
     may need a new session.
3. **Project id.** Done with step 2 by the same command.
4. **MCP server name in the person's Claude settings.** After the folder is
   renamed (an entry kept for one folder is filed by that folder's path), find
   the entry with `claude mcp get operad-next`, remove it with
   `claude mcp remove operad-next`, and add it as `operad` with a token, as
   `docs/dogfood.md` says. The tools' names change from `mcp__operad-next__*`
   to `mcp__operad__*`: change any permission rule or hook that names them.
