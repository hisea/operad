# Server settings

Answers: every setting of `projects.json`, `listen.json`, `tailnet.json`, `telegram.json`, `desktop-updates.json`, `access-grants.json` and `node.json`, and the environment variables.

All of these files are in the home (`~/.operad`), but for `node.json`. In the lists, a name in angle brackets stands for a chosen one, and `[]` for each entry of a list.

## projects.json

The [projects](projects.md). A bot adds and removes them when the person agrees. A change counts at once. To rename or move a project, use `operad serve rename-project` and not this file.

<!-- settings: src/cli/home-projects.schema.json -->

- `projects` (group; default `{}`; names of letters, digits, `.`, `-` and `_`): The projects by name. The name is what the apps show and what tasks and tools use.
- `projects.<project>.path` (text; required; not empty): The repository folder; absolute, or relative to the home.

<!-- /settings -->

## listen.json

The addresses the server answers on: see [Pair a phone or another computer](pairing.md). A change counts after `operad serve restart`.

<!-- settings: src/connection/listen.schema.json -->

- `addresses` (list of text; default `["127.0.0.1"]`): The addresses the server listens on. 0.0.0.0, :: and public addresses are refused.

<!-- /settings -->

## tailnet.json

The server's Tailnet node: see [Pair a phone or another computer](pairing.md). **Tailnet node** in the desktop app's settings changes `enabled`; the others are changed only here. A change counts at once.

<!-- settings: src/connection/tailnet/tailnet.schema.json -->

- `enabled` (true or false; default `false`): Whether the tailnet node runs while serve runs.
- `hostname` (text; default `""`): The name this node asks the tailnet for. Empty uses `operad-<machine name>`.
- `controlUrl` (text; default `""`): A Headscale control server. Empty uses Tailscale's own control server.
- `allowUsers` (list of text; default `[]`): Tailnet users, by login name or user id, and tags whose devices may reach serve besides the owner's own.

<!-- /settings -->

## telegram.json

Who may write from [Telegram](telegram.md), and to which bot. The token is in another file, `secrets/telegram.json`. A change counts after `operad serve restart`.

<!-- settings: src/connection/telegram/telegram.schema.json -->

- `users` (list of whole numbers; default `[]`; each 1 or more): The Telegram chat ids whose private messages become messages to one of the home's bots.
- `bot` (text; default `default`; not empty): The bot a Telegram chat is bound to when the chat writes first.

<!-- /settings -->

## desktop-updates.json

Where the desktop app's [updates](updates.md) come from. A change counts at the next merge or start of the server.

<!-- settings: src/connection/desktop-updates.schema.json -->

- `$schema` (text; no default): The address of this file's JSON Schema, for an editor. It changes nothing in operad.
- `project` (text; required; not empty): The project whose main branch the desktop app is built from: this repository's name in projects.json.
- `sign` (text; required; not empty): The code signing identity, "Developer ID Application: …", or - to sign ad hoc.

<!-- /settings -->

## access-grants.json

Targets outside the computer that repeated work may write to without asking. No page, command or task of this version writes or reads this file: leave it out.

<!-- settings: src/agents/access/access-grants.schema.json -->

- `flows` (list of groups; required): The flow definition identities last seen.
- `flows[].flow` (text; required; not empty): The flow's name.
- `flows[].digest` (text; required; not empty): The digest of the definition last seen.
- `flows[].id` (text; required; not empty): The generated identity of that definition; a change makes a new one.
- `grants` (list of groups; required): The targets a person allowed for one flow definition.
- `grants[].flow` (text; required; not empty): The flow the grant belongs to.
- `grants[].definition` (text; required; not empty): The definition identity the person answered for.
- `grants[].kind` (text; required; `channel`, `mail`, `post`, `repository`, `service`, `command`): What kind of outward write the target takes.
- `grants[].target` (text; required; not empty): The exact target, as the question names it.
- `grants[].by` (group; required): Who allowed the target.
- `grants[].by.via` (text; required; not empty): The client the person answered from.
- `grants[].by.id` (text; required; not empty): Who answered, as the client names them.
- `grants[].at` (number; required): When the person answered, in epoch milliseconds.

<!-- /settings -->

## node.json

On a [worker node](worker-nodes.md), in `~/.operad-node`. `operad node join` writes it; do not edit it.

<!-- settings: src/cli/node.schema.json -->

- `$schema` (text; no default): The address of this file's JSON Schema, for an editor. It changes nothing in operad.
- `server` (text; required): The server's address: its https address on the tailnet, or `http://127.0.0.1:<port>` for a test.
- `node` (text; required; letters, digits, `.`, `-` and `_`, up to 63 characters): The node's name, as the server knows it and a queue names it.
- `serverKey` (text; required; 43 characters of base64url): The server's Ed25519 public key, 32 bytes in base64url, pinned when the node joined.

<!-- /settings -->

## The environment

- `OPERAD_HOME`: the home, instead of `~/.operad`.
- `OPERAD_PORT`: the port, instead of 8766.
- `OPERAD_MCP_URL`, `OPERAD_TOKEN` and `OPERAD_TOKEN_FILE`: the address and the token for `operad mcp`.
- `OPERAD_NODE_DIR`: a worker node's folder, instead of `~/.operad-node`.
