The chat of an opened task: what the agent was given, what it said, and what a review found.

The consumer provides the messages in order, each with its sender and time, and a review's findings as data.

- An agent's message starts with `op-who`: a round mark with the agent's first letter, its name, the time. Under the message is a Copy button and, at the right end, `op-stat`: how long the reply took and how many tokens it used ("3m 48s · 86k tokens"). The server does not store these two yet; until it does, the line shows only Copy.
- **Given to the agent** is on `fill`; **said by the agent** has no box. That is how a reader tells the two apart. The person's message is at the right, as `op-mine`, with no name. Any other sender has `op-who` above a full-width `op-given`: the project's name for an agent session that opened the task, "operad" for the server.
- **The brief** (`added` in a message) is never shown in the message. It is one `op-fold` line above it: Brief and the name of its file. Opened, it shows its text as Markdown in `mid`, 13px, under the line.
- A message to the agent longer than six lines shows six and a chevron; a click opens it. An agent's message is never cut.
- Every message is drawn as Markdown. Each message of an agent is its own paragraph; messages in a row from one sender within five minutes share one name and time.
- **Findings** are data, not text: the `findings` block never shows as code. Order them critical, major, minor, nit. Each is an `op-finding`: the severity in words, the summary, the fix, then the file and line in mono. `critical` and `major` are `bad`.
- The state is said once, beside the steps: the step's word while the task works, the state's word otherwise, with the reason after a comma.
