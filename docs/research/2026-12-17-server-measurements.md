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

The scripts stop every serve process and the processes it started through the
platform process-group helper, remove their temporary roots on success, error,
`SIGINT` or `SIGTERM`, and check that no tracked process is left. Their results
below are from one run of each on the machine above.

## Start time

Command: `bun scripts/measure/start-time.ts`.

The script spawns `bun bin/operad.ts serve --home <temp> --port <free>` and
records from just before the spawn until the first HTTP answer on the port
(`POST /mcp` without a token gets `401`), then stops the server. Each median is
of 10 runs.

- **Cold**: every run gets a fresh operad home, a fresh user `HOME` and a fresh
  `BUN_RUNTIME_TRANSPILER_CACHE_PATH` folder. For the populated home each cold
  run gets a fresh copy of a seed home holding one git project and 50 closed
  stored tasks. Bun 1.4.3 honours `BUN_RUNTIME_TRANSPILER_CACHE_PATH` for its
  runtime transpiler cache: with it set to an empty temporary folder, a serve
  wrote `.pile` files there and none under `$HOME`.
- **Warm**: the operad home has been served once before, and the user `HOME` and
  the explicit `BUN_RUNTIME_TRANSPILER_CACHE_PATH` folder were primed by one
  earlier serve. Every run is still a new Bun process.

OS page cache was not dropped for either case (`purge` failed with "Operation
not permitted" without root).

| Home | Cold median | Cold range | Warm median | Warm range |
|---|---:|---:|---:|---:|
| Empty home | 108.45 ms | 104.05-119.70 ms | 69.60 ms | 67.56-70.95 ms |
| 1 project + 50 stored tasks | 107.02 ms | 104.84-149.29 ms | 72.23 ms | 70.48-73.03 ms |

The 50 stored tasks added no measurable startup time beyond run-to-run noise.
The warm start was about 39 ms faster on the empty home and about 35 ms faster
on the populated home; cold runs used an empty Bun runtime transpiler cache
folder and warm runs reused the primed one, while the OS page cache stayed warm
for both.

## Memory and CPU of serve

Command: `bun scripts/measure/load.ts`.

The script samples only the main serve process with
`ps -o rss= -o time= -p <serve-pid>` (not agent workers or command children).
One untracked serve primes Bun's runtime transpiler cache under the temporary
user home, then both measurements start with that cache warm. CPU is the change
in the process's cumulative CPU time over the measured wall interval, shown both
as CPU seconds and as average percent of one core.

### Idle for 60 s

Home: one project and 50 closed stored tasks, with the fake agent configured.
Samples: 120 RSS samples every 500 ms over 60,004.6 ms.

| Item | Result |
|---|---:|
| RSS median | 69.2 MiB |
| RSS minimum / maximum | 68.9 / 69.7 MiB |
| RSS at end | 69.7 MiB |
| CPU time | 0.09 s |
| CPU average | 0.15% of one core |

### Two fake-agent tasks through prepare, work, check and merge

Home: a fresh temporary home with one git project, fake agent with 2 sessions,
default queue with 2 places, project `prepare` command `sleep 2`, project check
command `sleep 2`, and `doneBy: "checks"`. Two tasks were opened concurrently
over MCP. The script waits on the server's channel SSE stream for both to reach
`done`, then verifies `read_task` says `done` for both and that `main` contains
both merged files (`fake-fake-1.md` and `fake-fake-2.md`). The prepare and check
commands are also run by the merge step, so the two tasks took 14,822.8 ms wall
time; 278 RSS samples were taken every 50 ms.

| Item | Result |
|---|---:|
| RSS before tasks | 69.6 MiB |
| RSS median during tasks | 74.3 MiB |
| RSS peak | 75.3 MiB |
| RSS at end | 75.3 MiB |
| CPU time | 0.13 s |
| CPU average | 0.877% of one core |

The main serve process changed by about +6 MiB RSS and used 0.13 CPU seconds
across the two complete task pipelines. The work of the prepare/check commands
and the real model/tool work of an agent are in child processes and are not in
these two figures.

## Size of what would ship

Command: `bun scripts/measure/size.ts`.

| Item | Size | `size.ts` JSON field |
|---|---:|---|
| Bun 1.4.3 executable (`process.execPath` after resolving symlinks) | 70,469,776 bytes = 67.2 MiB | `bun.binaryBytes`, `bun.binaryMiB` |
| `bun build --compile bin/operad.ts` output | 73,075,058 bytes = 69.7 MiB | `compiled.bytes`, `compiled.mib` |
| `src/` | 1,671,304 bytes = 1.59 MiB, 172 files | `src.bytes`, `src.mib`, `src.files` |

`bun build --compile` succeeded (`compiled.ok` true) in 203.6 ms
(`compiled.timeMs`) and reported `bundle 143 modules` in `compiled.stdout`. The
compile was written to a temporary folder and removed.

The compile output is not by itself a complete standalone server for the
claude and pi integrations: `src/agents/worker/process-session.ts` starts
`src/agents/claude/child.ts` and `src/agents/pi/child.ts` as file paths relative
to `import.meta.url`; a compiled main entry does not make those two worker
entries available as files next to the binary. Shipping a single executable
would need those workers bundled or shipped separately, or the launch path
changed.

`src/` detail: 164 TypeScript files, 1,643,280 TypeScript bytes, 45,465
TypeScript lines (fields `src.tsFiles`, `src.tsBytes`, `src.tsLines`). The
`src/agents/` module is 71 files, 770,284 bytes (752 KiB), 68 TypeScript files,
762,564 TypeScript bytes and 20,518 TypeScript lines (fields `agents.files`,
`agents.bytes`, `agents.kib`, `agents.tsFiles`, `agents.tsBytes`,
`agents.tsLines`).

The package sizes in this report come from this checkout's `node_modules`.
The `@anthropic-ai/claude-agent-sdk` directory size (5,127,413 bytes = 4.9 MiB,
field `agents.packageBytes["@anthropic-ai/claude-agent-sdk"]`) is from an
install whose `package.json` overrides map every
`@anthropic-ai/claude-agent-sdk-<platform>` native package to
`empty-npm-package@1.0.0`; it is not the size of an install that carries the
SDK's native packages.

## Agents module and Rust options

### Measured

From reading `src/agents/` and the package manifests, plus the byte counts from
`bun scripts/measure/size.ts`:

| Part of `src/agents/` | TypeScript lines | Bytes |
|---|---:|---:|
| `pi/` | 2,369 | 88,746 |
| `claude/` | 2,416 | 93,049 |
| `worker/` (shared child protocol, local/process sessions) | 3,105 | 110,310 |
| `access/` | 2,791 | 113,700 |
| `usage/` | 1,692 | 67,041 |
| `codex/` | 1,889 | 68,847 |
| `acp/` | 1,123 | 39,975 |
| `runtime/` | 1,284 | 43,393 |
| `grok/` | 928 | 35,872 |
| `agy/` | 938 | 34,408 |
| `radian/` | 639 | 24,348 |
| root files (`adapter.ts`, `fake.ts`, `index.ts`, `limits.ts`, `settings.ts`) | 1,344 | not counted separately |

Each row's lines and bytes are `agents.groups.<name>.tsLines` and
`agents.groups.<name>.bytes` from the `size.ts` JSON; the root row is
`agents.rootTsLines`, and the agent totals are `agents.tsLines` and
`agents.bytes`. The root files are included in `agents.bytes` but not in a
separate group object.

All of it is TypeScript, but only some of the agent library work runs inside the
Bun process that serves HTTP; the rest crosses an external program boundary:

- **claude**: `src/agents/claude/child.ts` runs in a Bun child process started by
  `worker/process-session.ts`, imports `@anthropic-ai/claude-agent-sdk`
  (0.3.319; installed directory 5,127,413 bytes = 4.9 MiB, with the overridden
  native packages noted above), and spawns the person's `claude`. The SDK is
  TypeScript/JavaScript. In addition, `src/agents/usage/sources/claude-sdk.ts`
  dynamically imports that same SDK in the main serve process when Claude usage
  is read, and `claude/worker.ts` has a static SDK import that `claude/index.ts`
  reaches at module load.
- **pi**: `src/agents/pi/child.ts` also runs in a Bun child process started by
  `worker/process-session.ts`, and dynamically imports the person's installed
  `@earendil-works/pi-coding-agent` (1.7.0 in this checkout; installed package
  directory 25,006,804 bytes = 23.8 MiB, field
  `agents.packageBytes["@earendil-works/pi-coding-agent"]`; the whole
  `@earendil-works` scope with its dependencies 34,395,799 bytes = 32.8 MiB,
  fields `agents.piScopeBytes` and `agents.piScopeMiB`). pi is a pure
  TypeScript/JavaScript package with no external agent CLI protocol in the
  current integration: the worker calls its library functions and hooks
  (including the access `tool_call` hook, pruning `context` hook and operad's
  question tool). The pi package itself is a dev dependency for tests and types
  here; at runtime the worker finds the person's installed copy. So pi does not
  run in the main serve process today, but it does run under the operad-managed
  Bun runtime in a child process rather than as an external agent process of
  another language.
- **codex, grok, agy, radian**: their adapters are TypeScript protocol clients
  that start the person's external `codex app-server`, `grok`, `agy` or `radian`
  process and speak JSON-RPC or ACP over stdio. No TypeScript agent library for
  those agents is loaded in the server.

### Opinion, not measured

These are guesses from reading the code, not prototypes or measurements. No
Rust server or bridge was built or timed.

- **Guess — keep the pi child boundary**: a Rust server could start a Bun (or
  Node) child running the existing JSON-line pi worker. This would need a
  JavaScript runtime and the pi worker on the machine (or shipped as a
  sidecar); its size, start time and memory were not measured.
- **Guess — bridge to pi's CLI or `./rpc-entry`**: a Rust server could instead
  speak to pi through its CLI or `./rpc-entry`. The current access hook,
  pruning hook, custom ask tool, session resume and model choice are library
  hooks, so a bridge would have to reproduce them; the work and behaviour were
  not measured.
- **Guess — rewrite pi's integration in Rust**: a Rust server could reimplement
  the pi agent loop and providers. That is new work, not a binding; its effort
  and behaviour were not measured.
- **Guess — keep the claude child boundary**: the task worker already crosses a
  child-process boundary, so a Rust server could keep spawning a Bun child with
  the existing Agent SDK worker (again requiring a JavaScript runtime and SDK on
  the machine), or move the usage reading from the main serve process into that
  child. Its size and runtime cost were not measured.
- **Guess — bridge to the `claude` CLI/protocol**: a Rust server could speak to
  `claude` directly instead of loading the Agent SDK. The required protocol work
  and its behaviour were not measured.
- **Guess — rewrite the other adapters**: for codex, grok, agy and radian, a
  Rust server could reimplement the TypeScript JSON-RPC/ACP clients or route
  through a bridge, while the external programs stay external. Its work and
  behaviour were not measured.

## What the numbers support

- The measured TypeScript serve process starts and answers in about 107-109 ms
  cold and 70-72 ms warm (medians of 10), is about 69 MiB RSS idle and about
  75 MiB peak through two fake tasks, and used 0.09 CPU seconds over 60 s idle
  and 0.13 CPU seconds through the two-task flow.
- The measured source is 1.59 MiB (`src/`), the Bun executable is 67.2 MiB, and
  the compiled main entry is 69.7 MiB. The agents module is 20,518 TypeScript
  lines (752 KiB).
- The measurements cover the current TypeScript server process, the three
  measured sizes and fake tasks. They do not measure a Rust server, real agent
  work, the child-process memory or CPU, the apps, or uptime beyond 60 s, so
  they do not show whether a Rust server would reduce these numbers or by how
  much.

## Not measured

- Real agents (pi, claude, codex, grok, agy, radian), real model or tool work,
  and agent worker/command child CPU and memory. Every task measurement used the
  fake agent.
- Uptime past 60 s: idle was sampled for 60 s only, with no long-run memory
  trend, leak check, timer drift check or long task duration.
- The desktop app (`desktop/`) and the iPhone app (`ios/`): no client start,
  render, network, memory or CPU was measured.
- A cold OS page cache: `purge` was not permitted without root, so the OS file
  cache stayed warm for cold and warm runs. Cold refers to the operad home, user
  `HOME` and explicit Bun runtime transpiler cache folder.
- Stores and task counts beyond one project with 50 closed tasks, concurrency
  beyond two fake tasks, working tasks that resume at startup, and homes with
  the real data or log sizes.
- A Rust server, a Rust binary, any pi/claude sidecar or bridge, and a compiled
  distribution that includes the child worker entries.
- The Claude Agent SDK on a real install with its platform native packages
  present; this checkout replaces them with an empty package as noted above.

## What would need measuring again later

- Real tasks with pi, claude, codex and the other agents, including the whole
  process tree (serve plus agent children and command children), CPU and RSS
  during model calls and tool calls, and idle memory after real sessions.
- Cold start after a reboot or after clearing the OS page cache, and start under
  the installed service on macOS, Linux and Windows.
- Idle and task memory/CPU after uptime longer than 60 s, larger stores and more
  stored tasks (including working tasks that resume on startup), and homes with
  the real data/log sizes from the dogfooding home.
- Desktop and iPhone app start, memory, CPU and interaction with the server.
- A compiled distribution that includes the child worker entries, and its size;
  the current `bun build --compile` measurement is the main entry only.
- A real Claude Agent SDK install with its native packages, for its actual
  shipped size.
- A Rust server of the same behavior: binary and shipped package size, cold and
  warm start, idle and task RSS/CPU, and the extra size and startup of any Bun
  child, pi package or Claude SDK bridge it needs for pi and claude.
