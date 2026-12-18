The chat of an opened task: what the agent was given, what it said, and what a review found.

The consumer provides the messages in order, each with its sender and time, and a review's findings as data.

- An agent's message starts with `op-who`: a round mark with the agent's first letter, its name, the time. Under the message is a Copy button and, at the right end, `op-stat`: how long the reply took and how many tokens it used ("3m 48s · 86k tokens"). The server does not store these two yet; until it does, the line shows only Copy.
- **Given to the agent** is on `fill`; **said by the agent** has no box. That is how a reader tells the two apart. The person's message is at the right, as `op-mine`, with no name. Any other sender has `op-who` above a full-width `op-given`: the project's name for an agent session that opened the task, "operad" for the server.
- **The brief** (`added` in a message) is never shown in the message. It is one `op-fold` line above it: Brief and the name of its file. Opened, it shows its text as Markdown in `mid`, 13px, under the line.
- A message to the agent longer than six lines shows six and a chevron; a click opens it. An agent's message is never cut.
- **Steps** are what the agent did between two pieces of its own words: its thinking and its tool calls, in order. They are never mixed into the words. A run of steps is one `op-run` line, folded: a chevron, the count ("31 steps"), and after a dot, in `err`, how many failed or were refused ("1 refused"). A run with nothing wrong shows the count alone.
- Opened, the run is an `op-calls` list on a 1px `edge` rail. A call is one `op-call` line at 12px: the tool's name in `weak`, its one-line summary in mono, cut with an ellipsis. Calls of one tool in a row are one line with the first summary and "×5" at the end; a click opens them. The list is at most 13 lines tall and scrolls inside, so a run of 140 steps never pushes the agent's words off the page.
- **Thinking** is an `op-thought` in the list: the word "Thinking" in `weak`, then the text in the reading face at 13px in `mid`, three lines until clicked. The agent's own words are 15px in `ink` and never inside the rail; size, colour and the rail tell the two apart.
- **A failed call** is `op-call bad`: its summary turns `ink`, "failed" in `err` at the end, and the error line under it in mono `err` (`op-call-why`).
- **A refused call** is never folded away. It is an `op-refused` block right under its run's line, open or folded: an `err` dot, "refused", the tool, its summary, and the reason in `ink` on the next line. An agent may stop right after a refusal; the reason must be on the page without a click.
- While the agent works, the last run's line shows the running call after the count, in `mid`, and the count goes up; nothing else moves.
- Every message is drawn as Markdown. Each message of an agent is its own paragraph; messages in a row from one sender within five minutes share one name and time.
- **Findings** are data, not text: the `findings` block never shows as code. Order them critical, major, minor, nit. Each is an `op-finding`: the severity in words, the summary, the fix, then the file and line in mono. `critical` and `major` are `bad`.
- The state is said once, beside the steps: the step's word while the task works, the state's word otherwise, with the reason after a comma.
