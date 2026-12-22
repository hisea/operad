# Tool servers

A tool server is a program that gives an agent more tools, over MCP: for your calendar, a database, a search service. You give one to a bot, and the bot has its tools in its chats and in the tasks it owns.

Only bots on claude and pi are given them.

## Add one

In the bot's settings, under **Tool servers**, press **Add a tool server…** and write its name and the command that starts it, such as:

```
npx -y some-server@1.2.3
```

You can also paste the `mcpServers` JSON that many servers show in their instructions.

- It must be a command that runs on this computer. A web address is not supported.
- A command that fetches a package must name its exact version. `@latest` or a range is refused, so the program does not change under you.
- A name is letters, digits, `-` and `_`, up to 40 characters. A bot has at most 20 servers.

A bot can propose a tool server itself. You then see the command it would run, and nothing is added until you agree.

## Secrets

Values such as API keys come with the pasted JSON, under `env`. operad keeps them apart, in a file only your account can read, and shows only their names. If one shows up in a chat or a tool's answer, it is replaced by `***`. That is a second guard, not a promise: a value that is encoded or split is not found.

A value needs at least 6 characters.

## When the tools change

operad remembers the tools a server had when it first started. If a later start finds a new tool, or another description or input, the server stays off and the inbox asks you whether to allow it.

Each server has a switch that turns it off and on. An off server keeps its secrets. **Remove** takes it away.

The tools follow the bot's [access level](access.md): below Full access, each use asks first.

The settings behind this are `bots.<bot>.mcpServers` in [Bots settings](settings-bots.md).
