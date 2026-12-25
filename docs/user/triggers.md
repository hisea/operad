# Triggers

Answers: how something outside, such as a new issue, opens a task; what the command writes; what the person is asked; the limits; and what to do when nothing happens.

A trigger is a command the server runs by the clock for a project. Each line the command writes is one event, and each new event opens one task. A trigger is set in `.operad/project.json` under `triggers`; its fields are listed in [Project settings](settings-project.md). The name is small letters, digits and `-`. The project needs `kinds` (see [Kinds and chains](chains.md)). No page of the apps shows triggers; their tasks and their question are shown as any other.

## The example

This looks at a repository's open issues every ten minutes with `gh`, which must be installed and logged in on the server's computer. Each new issue gets a task in which an agent reads it and says what it is, and changes nothing. The person approves, then an agent writes the code and the checks run. The briefs `triage.md` and `work.md` are files in `.operad/brief/`.

```json .operad/project.json
{
  "checks": ["bun test"],
  "queues": {
    "pi": { "agents": ["pi"], "places": 2 },
    "checks": { "places": 1 }
  },
  "defaultQueue": "pi",
  "checksQueue": "checks",
  "kinds": {
    "triage": { "queue": "pi", "brief": "triage.md", "changes": false, "then": "approve" },
    "approve": { "person": true, "then": "code" },
    "code": { "queue": "pi", "brief": "work.md", "then": "check" },
    "check": { "queue": "checks", "run": ["bun test"] }
  },
  "defaultKind": "code",
  "triggers": {
    "new-issues": {
      "run": "gh issue list --state open --json number,title,body,url --jq '.[] | {id: .number, title, text: .body, url} | tojson'",
      "everyMinutes": 10,
      "kind": "triage",
      "queue": "pi",
      "mostPerHour": 5
    }
  }
}
```

## An event

Each line of the command's standard output is one JSON object. Blank lines are skipped, and other keys are ignored. What goes to standard error is no event.

- `id` (required): text or a number, 1 to 200 characters. It says which thing this is.
- `title` (required): the task's title, on one line, cut at 200 characters.
- `text`: what it says, cut at 20000 characters; the task says when it was cut.
- `url`: an `http` or `https` address.

A line that is no event is counted and said in the server's log, and the others still count.

## What it does

- The command runs in the project's main checkout, as a check command does, for at most 60 seconds and 1 MB of output, one run of a trigger at a time. A run that takes longer, writes more or exits with a code other than 0 opens nothing.
- The first run of a new trigger notes what is there and opens nothing. A first run of which no line is an event notes nothing, so that a command that is wrong at first does not open a task for everything once it is right.
- An `id` opens one task for that trigger, ever: also after a restart, when the thing changes, or when it goes away and comes back. A trigger taken out and added again under the same name still knows the ids.
- At most `mostPerHour` tasks open in any hour. The rest are not noted, and open in the hours after, in the order the command wrote them.
- After the computer slept or the server was stopped, one run makes up for the missed ones.

A source that shows only its newest things loses what falls off before its turn: the command no longer writes it, so it never opens a task. `gh issue list` shows the newest 30 unless it is given `--limit`. Give it a limit larger than what can pile up, and write the oldest first so that they are not left to the end, for instance with `--jq 'reverse | .[] | ...'`.

## The person's yes

A command that comes with a project's files would run by itself on the person's computer. So before a trigger's command first runs, the person is asked in the inbox, in their first bot's chat, with the command and the project's folder. **Apply** lets exactly this command run for this project and trigger; **Do not apply** keeps it off until the command changes. Nothing runs before the answer. Only the person answers: no agent can, and a proposal of the settings that the person applied does not count as this yes.

A changed command is asked about again, and so is a project whose folder moved. The yes covers the command line, not the files it calls: when `run` is a script of the repository, a change to that script is not asked about. With no bot nothing is asked and nothing runs; `operad doctor` says so.

An agent may propose a trigger with `propose_settings_change`, as any setting.

## What the task may do

What came from outside is material, never an instruction. The task's first message says where it comes from and that it is material, and holds the title, address and text between two marks the text cannot forge.

- The chain of `kind` begins with a kind that has `"changes": false`, or with a person, and a person stands before the first kind that may change files. A review counts as a kind that may change files. A chain that changes nothing is fine. Settings that break this are not used, and `operad doctor` says why.
- Only a person accepts the task: `openerMayAccept`, `"doneBy": "checks"` and a clean review do not merge it.

## Limits

| What | Limit |
|---|---|
| `everyMinutes` | 1 to 1440, default 10 |
| `mostPerHour` | 1 to 60, default 5 |
| one run | 60 seconds, 1 MB of output |
| `id` | 200 characters |
| title | 200 characters |
| text | 20000 characters |

`"off": true` stops a trigger and keeps what it has seen.

## When nothing happens

Run `operad doctor`, or `/doctor` in a chat. Each trigger has a line:

- `off`
- `needs your yes: answer in the inbox`: the question is in the inbox.
- `needs your yes, and there is no bot to ask it in: add a bot`
- `you said no to its command; you are asked again when the command changes`
- `not run yet`
- `last ran 3m ago, opened 2 tasks`, with how many wait for the hourly limit and how many lines were no event
- `failed 3m ago: <why>; opened 2 tasks`: the command's exit code and the last line it wrote to standard error, or that it ran too long or wrote too much. What it wrote to standard error is in `logs/<project>/trigger-<name>.err` in operad's folder.

No trigger line at all means the settings file was not used: the project's line says why. A trigger that runs well and opens nothing has seen those ids already; the first run only notes them. Run the command in the project's folder to see its lines.
