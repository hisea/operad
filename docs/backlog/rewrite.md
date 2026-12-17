# The rewrite

Touches: ADR 0001 and 0002 of this repository, and the old repository's ADRs listed under "ADRs" below (old numbers).

`docs/tla/` holds a TLA+ model of the task rules of ADR 0002 (see "Checked with TLA+" below).

The owner decided on 2026-12-15 to rewrite operad around four things (bots, tasks in a project, any agent, desktop and phone), to drop the plugin abstraction, and to simplify plan and task. The two ADR drafts state the target. This file holds the order of work and what is still open.

## How

A new small core is built in this repository, and the parts of the old repository worth keeping are copied into it with their tests. The current system keeps doing the daily work until the new one does all four things; then the clients switch and the old packages are deleted. The current code is not taken apart in place: the plugin registry is at the entry of every package, so each step in place would have to keep three clients working.

## Order

1. Done 2026-12-16: the owner reviewed the two ADR texts and answered the open questions below.
2. Done 2026-12-16: the two ADR texts are `docs/adr/0001` and `0002` of this repository, in force here. The old repository (operad-io/operad) keeps its own ADRs until the switch.
3. store, platform and agents move first (they change least), into `src/<module>/` of this repository. The platform layer was copied from the old engine (old task T-1010).
4. chats, then bots (a bot is a chat with a memory).
5. projects: task as a chat, the fixed pipeline, the check rule, `after`, the merge switch, the tools of a project's chat.
6. connection: fixed HTTP resources and MCP over HTTP with per-session tokens.
7. Desktop, then iOS: one chat page, the fixed pages. Both move into this repository (`desktop/`, `ios/`; owner, 2026-12-16): the old operad-desktop and operad-ios repositories are read and copied from, not continued. The checks then run per part a change touches (server, desktop, ios).
8. Move the home's data, switch over, delete the old packages and their ADRs.

## Where current code goes (by package name, not yet by reading the code)

| Now | Goes to |
|---|---|
| engine `log`, `kernel` | store |
| engine `platform` | platform, unchanged |
| engine `plugin`, `views`, `flow`, `trigger`, `loop/code-watch` | deleted |
| engine `runner` | the task pipeline and the mid-chat question only |
| engine `http`, `tailscale` | connection |
| `harness`, `access-match`, `pool` | agents; pools become a project's queues |
| `chat` | chats |
| `bot`, `memory` | bots (routines become tasks with a start time) |
| `source-cron` | deleted; the tasks module starts a task at its time |
| `dev`, `shell`, `mcp`, `review-grading` | projects (git, check, merge queue, flaky handling kept; plan, project flows, auto levels, rework and reject states dropped) |
| `cli` | only `serve`, `doctor`, `pair` and the `mcp` bridge (ADR 0002 D11, owner 2026-12-16); daily work moves to the apps, MCP tools and skills |
| `tui` | deleted |
| `telegram` | connection: a way to chat with a bot and to get pending items |
| `usage` | agents: built in, shown with each agent's settings |
| `terminal` | kept (the Terminal page stays) |

## ADRs

- Void with the plugin and display layer: 0006, 0007, 0010, 0011, 0012, 0013, 0014, 0015, 0016, 0018, 0019, 0029, 0034.
- Rewritten with the direction: 0002, 0004, 0020, 0032.
- Kept, to be re-read against the new boundary: 0003, 0005, 0008, 0009, 0021 to 0028, 0030, 0031, 0035 to 0039, 0041, 0043.
- Depend on the open questions: 0017, 0033, 0040, 0042.

This grouping is from each ADR's title and index line only.

## From Noop (huacnlee/noop, read 2026-12-16)

Noop is a Bun + TypeScript server with a Native Shell client, by the author of Native Shell. Taken:

- The server is a system service (launchd, systemd, a Windows scheduled task) that outlives any app; the apps never start it (T-0017, owner 2026-12-16). This also removes Native Shell's gap that a process an app starts ends with the app.
- For step 7: a decision card for a question (one row per choice, the recommended one marked, an "other" reply, read-only once answered), which maps to our pending items; task ids in a message shown as small chips with the task's state that open the task (TextView renderCustom); a tray item that shows how many things wait for the person; a timeline list that rests at the bottom and keeps its place while a reply grows (List alignment "bottom" with maintainVisibleContentPosition); client code updated in the background as a signed package, separate from updates of the app itself.
- If the desktop moves to Native Shell: logic (the protocol, state) in plain modules tested with bun:test, views tested with `nsh test`; the test rules then need a desktop exception (no real-time waits stays).

Not there to copy: tool calls, token-by-token streaming, code highlighting, mermaid, a keychain (Noop keeps its token in plain storage).

## The menu bar (owner, 2026-12-16)

The owner wants a menu bar item like CodexBar's, simpler. One panel from the menu bar icon:

- At the top: how many things wait for the person (pending), each opening its task or chat.
- One row per agent in use (claude, codex, pi's provider, grok, agy): its name, a bar of the share left in its tightest window, and when that window resets; a line under it when the number is stale. Tapping a row shows that agent's other windows (for Claude: session, weekly, the model-specific weekly).
- At the bottom: open the app, settings, quit.
- Not shown: cost estimates, token counts, charts, past windows.
- Every provider in use has a row with its share left (owner): Claude, Codex, OpenCode Go, Antigravity and Grok, from the old repository's five usage sources. A provider whose numbers cannot be read keeps its row with the reason and the last known numbers marked stale.

The numbers come from the agents module's usage (T-0005). The panel is a small window placed under the menu bar icon; both Electrobun and Native Shell give the icon's position on click.

## Later, after dogfooding

The first goal is dogfooding: this repository's own tasks run on this server, led over MCP (tasks T-0015 to T-0018). These come after it.

- Built-in tailnet node (step 6, connection): copy the old repository's `packages/tailscale` (libtailscale through bun:ffi, about 2400 lines, hand-tested 2026-12-13/14: login link as a pending item, ts.net certificate, tailnet users limited to the owner, the pairing token still required) into `src/connection/tailnet/` as part of the connection module, with its tests and prebuilt libraries per platform; then the same hand test on the phone over cellular. Windows was never built: try it on the Windows test machine. iOS keeps its embedded TailscaleKit (step 7). The desktop needs a node only when it reaches a server on another computer: with Electrobun it reuses the server's bun:ffi code, with Native Shell it would call the same library from its Rust module; until then such a desktop uses the Tailscale app.
- Open question (owner, 2026-12-16): should the server move to Rust? Decide after dogfooding, from measurements of the TypeScript server (CPU and memory of serve with real tasks, start time, the size of what is shipped with Bun included) and the cost of the agents' libraries that are TypeScript only (pi runs in process today).

## Found while dogfooding (2026-12-16)

The first tasks on the new server (subscription usage, short task ids, `rename_task`) showed these. Not started unless a line says so.

- A model per use (owner, 2026-12-16): today `agents.json` gives one model per agent for every project and queue, and an agent's name must be one of the known agents, so claude cannot write code with one model and review with another. Wanted: a model chosen per queue (and perhaps per task), for example claude on opus for work and on sonnet for reviews. Changes a setting a person sees: settle the setting's name and place with the owner first.
- Settings are read only when the server starts: a change to `.operad/project.json` (the review queue raised to 2 places) or to `agents.json` needs a restart, and a restart interrupts running tasks. Reread them while running, or say in `doctor` that a restart is pending.
- A person cannot see task state without asking the lead: the server has only `/mcp` until the desktop and iPhone apps are wired to it. The fixed resources are in `src/connection/api.json` (T 261217-s76j, in review); the apps are not wired yet.
- The lead's opening message shows in the task's chat as from the person, not from its opener.
- `.operad/logs/` is left untracked in the main checkout: ignore it in `.gitignore`, or write logs outside the repository.
- A task's title could not follow its brief when the brief changed: `rename_task` added (in review).
- Task ids were `task-<uuid>`: the owner chose `YYMMDD-xxxx`, for example `261216-k3m9` (in review).
- A merge waits for a place in the task's agent queue ("queue \"default\" is full") although it starts no agent: merges should not take an agent's place.
- A long task result is cut ("[1554 characters were cut]") in the channel event and in `read_task` too, so the lead cannot read a review's last findings anywhere: keep the whole result readable in `read_task`.
- Read-only reviews used Bash once before reading their brief's "no shell" line, and one had no Grep tool: which tools a read-only review has is not consistent.
- Channel events from the new server reach a Claude Code session only when it starts with `--dangerously-load-development-channels server:operad-next` (checked: a pending event arrived).
- A running bot cannot propose a task yet: bot sessions are not given operad's MCP tools (the server has project task tools over MCP, with no bot route); the tested `proposeTask` library call waits in the inbox for the person.

## Open questions for the owner

1. Decided by the owner on 2026-12-15: the terminal client (TUI) is dropped; Telegram stays; Usage is built in and follows the agents' settings; trigger rules are dropped (confirmed by the owner on 2026-12-16: "trigger先去掉，以后需要再说"; an outside event can open a task through the HTTP or MCP task tools if it is ever needed). The Terminal page stays (owner, 2026-12-16).
2. (Answered: review is a task, see 8.)
3. Answered 2026-12-16: the words are in ADR 0002 D2 (six nouns, five task states, four actions); the leading agent has no user-visible name; the word history is dropped.
4. The tagline "Orchestrate the flow, not the roles" no longer describes the product. The owner will think about a new one; it does not block the work (2026-12-16).
5. Decided by the owner on 2026-12-16: the new core lives in its own repository, hisea/operad (local `~/Code/operad-next`), not beside the old code. The old system keeps doing the daily work until the switch; then this repository takes the product name and the old one is archived.
6. Settings: 225 today. Which stay is decided module by module as each moves.
7. (Answered: agents and queues; a task is moved to the front of its queue. The word queue / 队列 is taken as approved by the owner's own proposal; confirm.)
8. Review is a task the project chat's agent opens (decided). Answered 2026-12-16: accepting a reviewed task is refused when its latest review read an older commit than the one to be merged (ADR 0002 D6).
9. Client framework. Superseded on 2026-12-17: the owner decided the desktop moves to Native Shell (nsh 0.10.0) now, after the gap research and the mermaid library choice of 2026-12-16 (merman, `desktop/research/mermaid/`). The desktop app bundles the server and, on first open, registers it as the person's system service (`operad serve install`: a login item on macOS, a scheduled task on Windows); the app never starts the server itself. Rust only in the desktop's own nsh module (keychain, mermaid); the server stays TypeScript, iOS stays Swift. Logic is tested with bun:test, views with `nsh test`. Windows on nsh is still to be tried on the Windows test machine. The earlier decision, kept for the record (owner, 2026-12-15, after the pilot): the two clients are built apart. The desktop stays React on Electrobun, iOS stays Swift; both rewrite their pages for the new interface. The desktop must support Windows, which rules out SwiftUI for both. The Native Shell pilot stopped after its first pass (docs/research/2026-12-15-native-shell-pilot.md); GPUI Kit, Lynx and the others were looked at and not chosen. Follow-ups: an early desktop task builds and runs the app on the Windows test machine (tray, starting serve, updates, the terminal page in WebView2, signing); if Electrobun fails there, only the shell changes (Tauri or Electron) and the pages stay. Desktop ADR 0003 says macOS only and has to change. The interface is described once and the TypeScript and Swift types and requests are generated from it.

## Risks

- Two systems run side by side until the switch.
- Most of the current tests are written against the plugin interface and will be rewritten, not moved. How many can move is not measured.
- The home's data (13 GB, of which 7 GB is check logs) has to be carried over or left readable.

## Checked with TLA+ (2026-12-16)

`docs/tla/Tasks.tla` models ADR 0002's task rules: states, the tasks a task comes after, queues with places, checks, repeated failures, acceptance and authorisation, merge and conflict, replies and close. A task holds a queue place while it is working or checking, not while it is merging (`Holding`), and a merge conflict returns it to the queue. `MC.tla` (two tasks, one queue of one place), `MC2.tla` (two unordered tasks in one queue of one place) and `MC3.tla` (three tasks, two queues) are checked with TLC against five invariants: work starts only on top of the tasks it comes after, what reaches main passed its checks, main only gets an accepted or authorised task, a done task's last instruction is on main, and a queue never holds more than its places.

Run: `java -cp tla2tools.jar tlc2.TLC -config MC.cfg MC` (and `MC2`, `MC3`), with `tla2tools.jar` from the TLA+ releases (1.8.0 was used).

The first draft broke four of these; each fix is now in ADR 0002:

1. A reply to a queued task started it, past the tasks it comes after and past its queue's places. Now a queued task stays queued (D3).
2. A reply during a merge was lost: the earlier version merged and the task was done. Now the reply stops a merge that has not written main (D3).
3. "Ended" let a task start after a task it comes after was closed and never merged. Now it waits for done, and becomes pending when that task is closed (D5).
4. A reply to that pending task started it at once, past its queue. Now the reply means "go on without it" and puts it back in its queue (D5).

Decided by the owner the same day, from the same pass: a pending task does not hold a queue place (D8); a failed check of the merged main branch is narrowed to the task that fails alone (D9); a cycle in "after" is refused (D5); a repeating task skips a time while its previous run is still going (D7).

Not modelled: the main-branch check covering several tasks at once, reviews, agents and their limits.

## From Wanda Bot (robbin/wanda, read 2026-12-16)

The first two points are decided and in ADR 0002 (D12, and D5's prepare step); the last two are for step 4 (bots):

- Memory loads in layers: a fixed snapshot at the start of each session (the person's profile, the bot's own text, its main memory, each with a size cap), a small index of topic files (first lines only), a topic's body only when the message names it or the agent asks for it, and history only on search.
- A scheduled bot task may have a preparing command that says there is nothing to do; the task then ends without starting the agent (for example: no new mail).
- A bot's reply can carry a mark that means "nothing to tell"; the person is not notified.
- A new repeating task runs only after the person confirms it once.

From a screenshot of the Wanda Bot app (shared by the owner, 2026-12-16), for step 7 (clients):

- The home shows counts split by what the person has to do: waiting for input, running, waiting to be looked at, then done and archived. In our words: pending split by its reason (a question or reply wanted, or acceptance wanted), working, and done. No new state is needed, only counts by pending reason.
- A task opened from a chat reports back into that chat (D4's opener): each progress report and each state change of the child task appears there as a card with the task's state and title, and opens the task when tapped. One chat ("Kickoff") leads tasks in two repositories this way.

## From Cindy (makecindy/cindy, read 2026-12-16)

Its team feature (a lead session opens worker sessions through MCP tools; workers report back with a tool; templates of roles) is close to our opener model. Taken, by the owner's decision the same day:

- A stale review does not count (ADR 0002 D6).
- The opener is told of a task's end even when the agent forgets to report: the server sends the last message with the event (T-0016).
- Opening a task returns a receipt that says whether it is queued (and why) or working (T-0016).
- A report can be silent: recorded, but no notification to a person (T-0016; the same as Wanda Bot's "nothing to tell" mark).
- Step 7: the queue settings page sets each agent of a queue by agent, model, effort and folder, grouped by computer, as Cindy's team dialog does. The words "team" and "template" are not taken: queues and a project's defaults say the same.

Not taken: merging with no check at all (Cindy relies on agent roles and remote CI), devices linked through an account and a hosted relay (we pair a phone to one home server over LAN or the tailnet), and long lead prompts full of queue rules (our rules live in the server).
