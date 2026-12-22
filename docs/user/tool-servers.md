# Tool servers

Answers: how a bot is given tools of other makers over MCP, what is accepted, where the secrets go, and why a server is off.

Only bots on claude and pi take them. The bot has the tools in its chats and in the tasks it owns.

## Add one

In the desktop app, in the bot's settings under **Tool servers**, press **Add a tool server…** and write a name and the command, such as `npx -y some-server@1.2.3`. The `mcpServers` JSON that many servers show can be pasted instead. A bot can also propose one; the person sees the command before it is added.

- It must be a command that runs on the server's computer. A web address is refused.
- A command that fetches a package must name its exact version. `@latest` or a range is refused.
- A name is letters, digits, `-` and `_`, up to 40 characters. A bot has at most 20 servers.

The switch of a server turns it off and on; an off server keeps its secrets. **Remove** takes it away. The settings are `bots.<bot>.mcpServers` in `bots.json`: see [Bots settings](settings-bots.md).

## Secrets

Values such as API keys come with the pasted JSON, under `env`, and need at least 6 characters. operad keeps them in `mcp-secrets.json`, which no agent may read, and shows only their names. A value that shows up in a chat or a tool's answer is replaced by `***`, unless it is encoded or split. Tell the person to enter a secret in the app, never in a chat.

## When a tool asks or a server is off

- Below Full access, each use of a tool asks first: see [What an agent may do](access.md).
- `Tool server "…" is off: …`: the line says why. operad remembers the tools a server had when it first started. When a later start finds a new tool, or another description or input, the server stays off until the person answers the question in the inbox.
