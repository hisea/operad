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
`--mcp-config` and claude's `mcpServers`. pi connects them with its own MCP
extension, given only these servers: its own `mcp.json` is never read. The
server name `operad` is reserved: every name that, after an agent's own
replacement of other characters by `_` and in lower case, starts with `operad`
is refused in both forms, and so are two names that are equal after it.
operad's own tools come in the request's `operad` field (a command, its arguments
and the names of the tools the server offers this session), started under that
name. A tool is the server's own, and outside the access profile, only when its
full name is `mcp__operad__` plus one of those names (`src/agents/access/mcp.ts`);
the prefix alone is no pass. Another server's `mcp__<server>__<tool>` is judged
by the profile's `allowMcp` in claude and pi alike.

grok, agy and radian are reached over ACP. What they do alike is in `acp/`: the
start of a run (`start.ts`), the run itself (`session.ts`) and its end from the
stop reason, a failed stage or the process that ended (`end.ts`). Each keeps its
start arguments, its access, its models and its own errors in its own folder.
`test/agents/promises.test.ts` holds what every agent promises alike.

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

## Subscription usage

How much of each subscription is left lives in `src/agents/usage/`, with one
source per provider: Claude (the Agent SDK usage control request, no credential
read), Codex (`codex app-server` `account/rateLimits/read`), OpenCode Go
(`GET /zen/go/v1/usage` with the key pi keeps), Antigravity (`agy usage`) and
Grok (`grok usage --json`, never a Grok credential file). `readAgentUsage`
returns one row per provider in use, from each agent's
configured model and the models project queues allow for the home's agents:
each window as share left, its reset time, when it was last read, whether it is
stale, and the tightest window. A source that cannot answer keeps its row with the last known
numbers marked stale and one line saying why. It answers at once from the last
readings, kept in memory only, and reads again behind the answer the providers
whose reading is older than a minute, one reading for all who ask meanwhile;
`watchAgentUsage` tells when one ends, and the change stream says `usage`. A
caller that cannot update its answer later passes `wait`. No reading is started
unless someone asks. Commands and HTTP fetch are
injected in tests; no runtime dependency is added. The apps read the rows
beside the agents' settings, at `GET /v1/settings/agents/usage`.

## The models of each agent

The models a form offers are what each agent's own program says it has (`src/agents/models.ts`, one `models.ts` in each agent folder), asked in the background with no turn and no token: claude by the initialize answer of its stream-json protocol, codex by its app-server's `model/list`, pi by the `get_available_models` answer of its RPC mode, falling back to `pi --list-models` and keeping any model that answer lacks (named `provider/model`, with the names the RPC answer gives), agy by `agy models` and grok by `grok models`. radian has no way to say. The `operad` program asks the installed agents of the settings once when its server has started; an agent installed later is asked at the first read. The answer is kept in memory, asked again after an hour and when the agent's program is another file; a question that failed is asked again at the first read after 60 seconds, and a list had before stays. Until the answer is there, and when it never comes, the list is the settings' model and the bot's own, and an agent with no list of its own takes a typed model. When a list arrives the change stream says `agents`, and an open form or model menu reads its choices again. A `pi` on PATH that does not run is passed over for operad's own, as for the login check.
