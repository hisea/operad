# Worker nodes

A worker node is another machine that runs a project's commands: its checks, and the command steps of a [chain](chains.md). Agents run on the server's computer, and main is written only there.

## What it needs

- Linux or macOS, with [Bun](https://bun.com), git, and what your checks need.
- Tailscale, in the same tailnet as the server. The node calls the server, at the server's `https://….ts.net` address, so [the server's Tailnet node](pairing.md) must be on.
- A copy of the operad repository for the first command. After it joined, the node takes the server's own version by itself.

## Join it

1. On the server's computer:

   ```sh
   operad serve join-code --node linux
   ```

   It prints a code, the fingerprint of the server's key and the command to run on the node. The code works once, for 10 minutes.
2. On the node, in the copy of the repository, run that command:

   ```sh
   bun bin/operad.ts node join https://<server>.<tailnet>.ts.net --code <code> --fingerprint <SHA256:…>
   ```

   It checks the fingerprint, makes the node's own key and installs a service that starts with the machine (on a Mac, when you log in).

The node keeps its files in `~/.operad-node`. Another folder is chosen with `--dir`, or with `OPERAD_NODE_DIR`. Its settings file is written once by this command: see [Server settings](settings-server.md).

## Use it

Name the node in a queue without agents, and send checks there:

```json .operad/project.json
{
  "checks": [
    { "run": "bun test", "queue": "linux" },
    "bash scripts/check-mac.sh"
  ],
  "queues": {
    "default": { "agents": ["claude"] },
    "linux": { "workerNode": "linux", "places": 2 }
  }
}
```

The two checks run side by side, and both must pass. Each place on the node has its own copy of the repository, where `prepare` runs too.

You write `workerNode` in the file yourself. An agent cannot propose it, nor which queue a check names.

## When it does not answer

Checks that need the node wait, and the task says `worker node "linux" does not answer`. They never run on the server's computer instead. They start when the node is back. A command that was running when the connection dropped goes on, and its output follows.

Once a node has joined, **Settings** in the desktop app lists it under **Worker nodes**, online or not, and when each was last seen. **Remove** deletes a node's key and ends its connection. A removed node needs a new code to join again.
