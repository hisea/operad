# Server measurements (2026-12-17)

This report measures the TypeScript server on this machine for the open question
in `docs/backlog/rewrite.md`: whether the server should move to Rust after
dogfooding. It changes no code under `src/`.

Machine: Apple M4, 32 GiB RAM, macOS 27.0.1 (Darwin 27.0.0), Bun 1.4.3
(`c6da4a4d3`). All scripts are under `scripts/measure/`, are TypeScript run with
Bun, add no dependency and are not part of `verify.sh`. Each uses temporary
operad homes and user homes under the OS temp folder, sets the child `HOME` into
that temp folder, removes `OPERAD_HOME` and `OPERAD_PORT` from its environment,
uses only the fake agent, and never uses `~/.operad-next` or `~/.operad`.

Commands used:

```sh
bun scripts/measure/start-time.ts
bun scripts/measure/load.ts
bun scripts/measure/size.ts
```

The three scripts clean up their temporary roots when they finish. Their results
below are from one run of each on the machine above.

## Start time

Command: `bun scripts/measure/start-time.ts`.

The script spawns `bun bin/operad.ts serve --home <temp> --port <free>` and
records from just before the spawn until the first HTTP answer on the port
(`POST /mcp` without a token gets `401`), then stops the server. Each median is
of 10 runs.

- **Cold**: every run gets a fresh operad home and a fresh user `HOME`, so Bun's
  transpiler cache under `$HOME/Library/Caches/bun` is empty too. For the
  populated home each cold run gets a fresh copy of a seed home holding one git
  project and 50 closed stored tasks.
- **Warm**: the operad home has been served once before, and the user `HOME` was
  primed by one earlier serve, so both the home and Bun's cache are warm. Every
  run is still a new Bun process.

OS page cache was not dropped for either case (`purge` failed with "Operation
not permitted" without root).

| Home | Cold median | Cold range | Warm median | Warm range |
|---|---:|---:|---:|---:|
| Empty home | 119.74 ms | 111.64-144.98 ms | 78.73 ms | 74.74-80.73 ms |
| 1 project + 50 stored tasks | 115.53 ms | 113.07-129.54 ms | 77.66 ms | 74.39-79.50 ms |

The 50 stored tasks added no measurable startup time beyond run-to-run noise.
The warm start was about 40 ms faster than the cold start, consistent with Bun's
TypeScript compile/transpile cache being the main cold-start difference.

## Memory and CPU of serve

Command: `bun scripts/measure/load.ts`.

The script samples only the main serve process with
`ps -o rss= -o time= -p <serve-pid>` (not agent workers or command children).
One untracked serve primes Bun's transpiler cache, then both measurements start
with that cache warm. CPU is the change in the process's cumulative CPU time
over the measured wall interval, shown both as CPU seconds and as average
percent of one core.

### Idle for 60 s

Home: one project and 50 closed stored tasks, with the fake agent configured.
Samples: 121 RSS samples every 500 ms over 60,004.9 ms.

| Item | Result |
|---|---:|
| RSS median | 69.8 MiB |
| RSS minimum / maximum | 69.6 / 70.2 MiB |
| RSS at end | 70.2 MiB |
| CPU time | 0.07 s |
| CPU average | 0.117% of one core |

### Two fake-agent tasks through prepare, work, check and merge

Home: a fresh temporary home with one git project, fake agent with 2 sessions,
default queue with 2 places, project `prepare` command `sleep 2`, project check
command `sleep 2`, and `doneBy: "checks"`. Two tasks were opened concurrently
over MCP. The script waits on the server's channel SSE stream for both to reach
`done`, then verifies `read_task` says `done` for both and that `main` contains
both merged files (`fake-fake-1.md` and `fake-fake-2.md`). The prepare and check
commands are also run by the merge step, so the two tasks took 14,963.9 ms wall
time; 282 RSS samples were taken every 50 ms.

| Item | Result |
|---|---:|
| RSS before tasks | 70.0 MiB |
| RSS median during tasks | 75.3 MiB |
| RSS peak | 76.9 MiB |
| RSS at end | 76.9 MiB |
| CPU time | 0.14 s |
| CPU average | 0.936% of one core |

The main serve process changed by about +7 MiB RSS and used 0.14 CPU seconds
across the two complete task pipelines. The work of the prepare/check commands
and the real model/tool work of an agent are in child processes and are not in
these two figures.

## Size of what would ship

Command: `bun scripts/measure/size.ts`.

| Item | Size |
|---|---:|
| Bun 1.4.3 executable (`process.execPath` after resolving symlinks) | 70,469,776 bytes = 67.2 MiB |
| `bun build --compile bin/operad.ts` output | 73,058,546 bytes = 69.7 MiB |
| `src/` | 1,649,851 bytes = 1.57 MiB, 171 files |

`bun build --compile` succeeded in 144.2 ms and reported `bundle 142 modules`.
The compile was written to a temporary folder and removed.

The compile output is not by itself a complete standalone server for the
claude and pi integrations: `src/agents/worker/process-session.ts` starts
`src/agents/claude/child.ts` and `src/agents/pi/child.ts` as file paths relative
to `import.meta.url`; a compiled main entry does not make those two worker
entries available as files next to the binary. Shipping a single executable
would need those workers bundled or shipped separately, or the launch path
changed.

`src/` detail: 163 TypeScript files, 1,621,827 TypeScript bytes, 44,793
TypeScript lines. The `src/agents/` module is 71 files, 769,687 bytes (752 KiB),
68 TypeScript files, 762,967 TypeScript bytes and 20,493 TypeScript lines.

## Agents module: TypeScript-only parts

From reading `src/agents/` and the package manifests, plus the byte counts above:

| Part of `src/agents/` | TypeScript lines | Bytes |
|---|---:|---:|
| `pi/` | 2,365 | 88,657 |
| `claude/` | 2,413 | 93,023 |
| `worker/` (shared child protocol, local/process sessions) | 3,105 | 110,310 |
| `access/` | 2,791 | 113,700 |
| `usage/` | 1,692 | 67,041 |
| `codex/` | 1,885 | 68,758 |
| `acp/` | 1,123 | 39,975 |
| `runtime/` | 1,284 | 43,393 |
| `grok/` | 924 | 35,783 |
| `agy/` | 934 | 34,319 |
| `radian/` | 635 | 24,259 |
| root files (`adapter.ts`, `fake.ts`, `index.ts`, `limits.ts`, `settings.ts`) | 1,342 | not counted separately |

All of it is TypeScript, but only some of the agent library work runs inside the
Bun process that serves HTTP; the rest crosses an external program boundary:

- **claude**: `src/agents/claude/child.ts` runs in a Bun child process started by
  `worker/process-session.ts`, imports `@anthropic-ai/claude-agent-sdk`
  (0.3.319; installed directory 5,127,413 bytes = 4.9 MiB), and spawns the
  person's `claude`. The SDK is TypeScript/JavaScript. In addition,
  `src/agents/usage/sources/claude-sdk.ts` dynamically imports that same SDK in
  the main serve process when Claude usage is read, and `claude/worker.ts` has a
  static SDK import that `claude/index.ts` reaches at module load.
- **pi**: `src/agents/pi/child.ts` also runs in a Bun child process started by
  `worker/process-session.ts`, and dynamically imports the person's installed
  `@earendil-works/pi-coding-agent` (1.7.0 in this checkout; installed package
  directory 25,006,804 bytes = 23.8 MiB, the whole `@earendil-works` scope with
  its dependencies 34,395,799 bytes = 32.8 MiB). pi is a pure TypeScript/JavaScript
  package with no external agent CLI protocol in the current integration: the
  worker calls its library functions and hooks (including the access `tool_call`
  hook, pruning `context` hook and operad's question tool). The pi package itself
  is a dev dependency for tests and types here; at runtime the worker finds the
  person's installed copy. So pi does not run in the main serve process today,
  but it does run under the operad-managed Bun runtime in a child process rather
  than as an external agent process of another language.
- **codex, grok, agy, radian**: their adapters are TypeScript protocol clients
  that start the person's external `codex app-server`, `grok`, `agy` or `radian`
  process and speak JSON-RPC or ACP over stdio. No TypeScript agent library for
  those agents is loaded in the server.

### What a Rust server would have to do instead

- For **pi**, a Rust server cannot load the pi TypeScript library in process.
  The least-change path is to keep the existing child boundary: start a Bun (or
  Node) child running the pi worker and speak its JSON-line stdin/stdout
  protocol, which needs a JavaScript runtime and the pi worker on the machine
  (or shipped as a sidecar). Another path is a bridge to pi's own CLI or
  `./rpc-entry`; that would not automatically provide the current library hooks
  for access control, pruning, custom ask tool, session resume and model choice,
  so those would have to be reproduced. A third path, rewriting pi's agent loop
  and providers in Rust, is new work, not a binding.
- For **claude**, the task worker already crosses a child-process boundary, so a
  Rust server could keep spawning a Bun child with the existing Agent SDK worker
  (again requiring a JavaScript runtime and SDK on the machine), or replace it
  with a direct bridge to the `claude` CLI/protocol. The usage reading, which
  currently imports the SDK in the main serve process, would also have to move
  behind that child/bridge or be rewritten against the CLI.
- For **codex, grok, agy and radian**, the external programs remain external;
  what a Rust server would have to do is reimplement the TypeScript JSON-RPC/ACP
  clients (or route through a bridge), not load a TypeScript agent library.

## What the numbers support

- The server process itself is small at rest and while orchestrating tasks:
  about 70 MiB RSS idle, about 77 MiB peak with two fake tasks, 0.12% of one
  core idle and 0.94% during the fake task flow, and 78 ms warm / 116-120 ms cold
  to answer on its port.
- The shipped runtime dominates the source: Bun is 67.2 MiB and the compiled
  start is 69.7 MiB, while `src/` is 1.57 MiB. The TypeScript agent orchestration
  is 20,493 lines (752 KiB); the pi and Claude libraries are JavaScript
  runtime work, and pi/claude integrations bring that runtime with them unless
  rewritten or moved behind a CLI bridge.
- These measurements do not include real model or tool work, agent worker
  processes (claude/pi child memory and CPU), or a Rust implementation. They
  therefore do not by themselves establish how much Rust would reduce the
  process cost or whether the saving justifies replacing the current server.

## What would need measuring again later

- Real tasks with pi, claude, codex and the other agents, including the whole
  process tree (serve plus agent children and command children), CPU and RSS
  during model calls and tool calls, and idle memory after real sessions.
- Cold start after a reboot or after clearing the OS page cache (not possible
  here without root), and start under the installed service on macOS, Linux and
  Windows.
- Larger stores and more stored tasks (including working tasks that resume on
  startup), and homes with the real data/log sizes from the dogfooding home.
- A compiled distribution that includes the child worker entries, and its size;
  the current `bun build --compile` measurement is the main entry only.
- A Rust server of the same behavior: binary and shipped package size, cold and
  warm start, idle and task RSS/CPU, and the extra size and startup of any Bun
  child, pi package or Claude SDK bridge it needs for pi and claude.
