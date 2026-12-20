# How a bot's memory and skills are kept to proposals

A bot changes its memory and its skills only through a proposal the person
accepts (ADR 0001 D6, ADR 0002 D12). A bot whose access is `edits` can write
in its own folder, so the folder's `memory/`, its `skills/` and each skill
folder it was given are protected by its access profile
(`botAccessProfile` in `src/bots/chat.ts`):

- Each is in `denyPaths`, so a write there is refused at every level, `full`
  included, and listed in `readPaths`, so the agent still reads them.
- The same profile goes to the bot's chat and to its tasks.

## Who enforces it

| Agent | Levels a bot can have | How the profile is enforced |
|---|---|---|
| claude | plan, edits, full | each tool call is judged by the access matcher before it runs |
| pi | plan, edits, full | the same matcher, in pi's own tool hook |
| radian | plan, edits, full | the same matcher, on radian's calls |
| codex | full only | starts at no other level; at `full` the matcher judges its approval requests |
| grok | full only | starts at no other level; at `full` each deny becomes a `--deny` rule, and a deny whose text holds a paren, brace, `$`, backtick or `|` is left out of the rules |
| agy | plan, full | starts at no other level; its deny rules are written as its own permission rules |

So at `edits`, the level this protection is for, the agents that carry it are
claude, pi and radian, and all three enforce it. codex, grok and agy refuse to
start at `edits`.

## What it cannot stop

The matcher reads the call, not what the program does:

- A program the agent runs that writes a file by itself (a script, an
  interpreter's one-liner) is not seen at `full`. At `edits` a command not known
  to only read asks the person first.
- A symbolic link the agent makes inside its folder that leads to `memory/` or
  `skills/` is not followed by the matcher.
- grok's rules cannot name a deny that holds the characters above.

A proposal's own paths do not have these gaps: a path the bot gives a proposal
stays inside the bot's folder, symbolic links included. A link that leads out,
a file that is a link and a `memory/` or skill folder that is a link out of
the bot folder are refused when the proposal is made and again when it is
written. A proposal writes only when every file is still as it was when the
proposal was made; otherwise nothing is written and the bot is told.
