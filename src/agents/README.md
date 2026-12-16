# Agent adapters

The agents module has one adapter per agent under its own folder: `claude`,
`pi`, `codex`, `grok`, `agy` and `radian`. Each implements the same small
`AgentAdapter` interface in `adapter.ts`; there is no plugin registry, runtime
loader or agent-specific step.

The `codex`, `grok`, `agy` and `radian` adapters were ported from the old
`packages/harness/*` packages. A start or resume request carries the folder,
prompt, access profile, optional `mcpServers` (named servers or the older
name-to-command map) and optional `operadTools` (started as the MCP server
named `operad`). The adapters feed those servers to Codex's `mcp_servers`
config, ACP's `session/new` and `session/load`, and radian's `--mcp-config`.

## What was dropped with the plugin interface

- Plugin registration (`definePlugin`), the plugin registry, step declarations,
  flows (`<agent>:prompt`), capability declarations, model and effort lists,
  settings schemas, setup guides, and the plugin `check` / signed-in / model
  probe commands.
- Step params and results: JSONL step logs, worker result records, timings,
  usage summaries, refusals, image-generation counts, skill lists in prompts,
  image inputs, trigger event notes, and resumed `askAnswer` paragraphs.
- The host-only waiting and resume path for questions, target grants, the
  `allow_always` user-file write, and step-scoped wall/stall limits (the module's
  `AgentSessions` and `limitSession` now apply the home's limits).
- Grok, agy and radian's install/model/sign-in helpers; their login and version
  checks remain plugin commands in the old repository.

Codex keeps its app-server protocol, approvals, questions, resume, steering,
cancellation, usage and model errors. Grok keeps full-access-only enforcement
with its deny rules converted to `--deny`. Agy keeps its temporary Gemini
settings directory and path rules. Radian keeps its core-tool startup,
`--max-model-calls` fuse, steering when advertised, ask-user forms, usage/cost
and too-old detection.
