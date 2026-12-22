# Worker nodes

Answers: how another machine joins to run a project's checks, command steps and the agent pi, what it cannot run, where its work goes, and what the person sees when it is away.

Merging, bots, and every queue that names no node stay on the server's computer.

## What it needs

- Linux or macOS, with [Bun](https://bun.com), git, and what the project's checks need.
- Tailscale, in the same tailnet as the server. The node calls the server at its `https://….ts.net` address, so [the server's Tailnet node](pairing.md) must be on.
- A clone of the operad repository for the first command. After it joined, the node takes the server's version by itself.
- To run agents: pi installed with its own installer (which keeps releases under `~/.pi/agent/install` and links `~/.local/bin/pi`), updated with `pi update` without restarting operad, and signed in on the node, by the person, once. operad neither reads nor sends that login. In a terminal on the node, `pi auth login <provider>` signs in, and `/login` in pi lists the providers.

## Join it

1. On the server's computer, `operad serve join-code --node linux` prints a code, the fingerprint of the server's key and the command to run on the node. The code works once, for 10 minutes.
2. On the node, in the clone, run that command:

   ```sh
   bun bin/operad.ts node join https://<server>.<tailnet>.ts.net --code <code> --fingerprint <SHA256:…>
   ```

   It installs a service that starts with the machine (on a Mac, at login).

The node's files are in `~/.operad-node`, or the folder given with `--dir` or `OPERAD_NODE_DIR`.

## Send work to it

Name the node in a queue in `.operad/project.json`. Only the person can: an agent's proposal to change `workerNode`, or which queue a check names, is refused. A change counts at once. With a name that has not joined, the work does not start, and the task says `queue "…" names worker node "…", which the home does not know`.

```json .operad/project.json
{
  "checks": [
    { "run": "bun test", "queue": "linux" },
    "bash scripts/check-mac.sh"
  ],
  "queues": {
    "default": { "agents": ["claude"] },
    "linux": { "workerNode": "linux", "places": 2 },
    "linux-pi": { "agents": ["pi"], "workerNode": "linux", "places": 2 }
  },
  "review": { "queue": "linux-pi" }
}
```

- `linux`, a queue without agents, runs commands: here the first check. The two checks run side by side, and both must pass.
- `linux-pi`, a queue with agents, runs pi there: here every review, and the work of each task opened in that queue. `prepare` runs in the task's folder there first.

## What an agent there cannot do

- Be another agent than pi: the task stops with `queue "linux-pi" names worker node "linux", which runs only the agent pi`.
- Use skills or tool servers. Bots and their own tasks always run on the server's computer.
- Read the node's logins. The project's `access` rules hold there as well; a path that starts with `~` means the node's home folder.

## Where the work goes

What the agent did comes back to the task's branch and folder on the server's computer when the agent ends: its commits and the files it left. The checks, the review and the merge find it there. A review gives back only its findings. The chat shows the agent's messages as they come, and a message to the task reaches it while it works.

When the task's files on the server's computer changed meanwhile, they are not overwritten. The task stops, and its line names the git ref that keeps the node's work, `refs/operad/worker-node/<task>`.

## When it is away

- Work that needs the node waits, and the task says `worker node "linux" does not answer`. Nothing runs on the server's computer instead. It starts when the node is back.
- A command or an agent that was running goes on there. Its output, its messages and its work follow when the node is back, and so do messages sent to it meanwhile.
- When the node or the server was started again, the agent goes on in the same session with the files it had.

Once a node has joined, **Settings** in the desktop app lists it under **Worker nodes**, **Online** or **Offline** with when it was last seen. **Remove** deletes its key and ends its connection; it then needs a new code to join again.

## When it does not work

- It stays away: check that the machine is on, that Tailscale runs on both sides, and that the node's service runs.
- `… (on worker node "linux", run: …)`: pi is not signed in there. Run that command on the node.
- `the agent process on worker node "linux" ended without a result`: the words after it are pi's own.
