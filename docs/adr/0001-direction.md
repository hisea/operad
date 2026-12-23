# ADR 0001: The Direction of operad

Status: accepted

## Background

operad does four things for one person: it keeps bots, it gets tasks done in a project, it works with any coding agent, and it is used from a desktop and a phone. A general layer under these four (flows a person writes, plugins that declare objects, actions and pages, clients that know no plugin) costs more than it gives: the clients still write each page by hand, and every feature passes through an interface that only the four things use.

## Decisions

### D1: operad does four things

- **Bots.** A bot is a chat that does not end. It has its own memory and a knowledge base, and it can start work on a schedule.
- **Tasks in a project.** A person tells a bot what they want in a project; it splits the work into tasks, follows them and gets them merged.
- **Any agent.** Claude Code, Codex, pi, Grok, Antigravity (agy) and radian are used through one adapter interface. A chat, a bot or a task names the agent it runs on.
- **Desktop and phone.** Both are clients of one server on the person's machine and do the three things above.

Anything that serves none of the four is not part of operad.

### D2: Everything is a chat

There is one object: a chat with an agent in a folder. A bot is a chat with a memory, with the tools to open and follow tasks. A task is a chat in its own worktree that ends with a check and a merge. The clients show both with one page. A project has no chat: opening it shows its tasks, and a person asks a bot about it (owner, 2026-12-23).

### D3: No plugins and no flows for a person to write

The server is a fixed set of modules that call each other directly (ADR 0002). There is no plugin interface, no plugin loading and no registry of object types. A task goes through one fixed pipeline; a person does not write flows.

### D4: The product is operad: TypeScript on Bun

- The command `operad` only starts and looks after the server (ADR 0002 D11); a person works through the apps, and an agent through MCP tools and skills. The npm package `@operad-io/cli` installs the command; the npm org and the GitHub org are `operad-io`, the repository is `operad-io/operad`, public, licensed MIT. The domain is `operad.io`.
- The runtime is Bun and the language is TypeScript for the server. The desktop app is TypeScript (TSX) on Native Shell (nsh), with small Rust modules of its own in `desktop/` for what nsh lacks (the keychain among them) (owner, 2026-12-17, replacing Electrobun); mermaid diagrams are drawn by the open source package nsh-mermaid (owner, 2026-12-23). The desktop app is installed as a packaged, signed macOS app (`nsh package`, a Developer ID with the Hardened Runtime) that updates itself with nsh's own updater (ADR 0002 D10): a downloaded app from operad's releases on GitHub, one built from source from the person's own server (owner, 2026-12-22); it is no longer run from source for daily use (owner, 2026-12-21). The iPhone app is on Native Shell too: TypeScript (TSX) in `ios/`, sharing the desktop's logic in `desktop/src/logic`, with Rust modules of its own for what nsh lacks on iOS (the tailnet node, the QR scanner; the keychain is shared with the desktop). It is the only iPhone app (owner, 2026-12-18; the app it replaced was removed on the owner's order, 2026-12-22; research in `docs/research/2026-12-17-nsh-ios.md`).

### D5: An agent is the person's own

operad ships no agent. It uses the agent binaries and the logins the person already has, and each adapter enforces the same access profile.

### D6: What operad does not do

- Merge without the check passing, whatever an agent reports about its own work.
- Merge without a person: an agent merges a task only when the person authorised it beforehand (ADR 0002 D4).
- Let an agent change its own prompts and policies directly; a bot changes itself only through a proposal a person accepts.
- Require a cloud service of operad's between the phone and the person's machine, or for the desktop app's updates. An app built from source takes them from the person's own server, which builds and serves them. A downloaded app reads them from the public files of operad's releases on GitHub (owner, 2026-12-22: a person who installed operad from the download must get new versions, and has no server that builds one). That is no cloud service of operad's: operad runs, stores and answers nothing there; the app asks for a file and adds no account and no identifier (GitHub sees the IP address, and macOS puts the app's name and version, its own network software's version and the computer's languages on the request); nothing of operad depends on the answer, so without it the app works as before; and it takes only what is signed with the key it was built with, so GitHub cannot put another program in its place.
