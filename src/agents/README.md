# Agent adapters

The agents module has one adapter per agent under its own folder: `claude`,
`pi`, `codex`, `grok`, `agy` and `radian`. Each implements the same small
`AgentAdapter` interface in `adapter.ts`; there is no plugin registry, runtime
loader or agent-specific step.

The `codex`, `grok`, `agy` and `radian` adapters were ported from the old
`packages/harness/*` packages. A start or resume request carries the folder,
prompt, access profile and optional named `mcpServers` (a named list or the
older name-to-command map). The adapters feed those servers to Codex's
`mcp_servers` config, ACP's `session/new` and `session/load`, radian's
`--mcp-config` and claude's `mcpServers`. pi has no MCP client, so its adapter
refuses a request that names any server. The server name `operad` is reserved and refused in both forms;
operad's own tools will come over MCP over HTTP with a per-session URL and
token in a later task.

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
- The old `operadTools` stdio server entry and its proxy environment list;
  operad's tools server is not started by an adapter.
- Grok, agy and radian's install/model/sign-in helpers; their login and version
  checks remain plugin commands in the old repository.

Codex keeps its app-server protocol, approvals, questions, resume, steering,
cancellation, usage and model errors. Grok keeps full-access-only enforcement
with its deny rules converted to `--deny`. Agy keeps its temporary Gemini
settings directory and path rules. Radian keeps its core-tool startup,
`--max-model-calls` fuse, steering when advertised, ask-user forms, usage/cost
and too-old detection.
