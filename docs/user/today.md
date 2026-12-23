# Today

Answers: what happened today in each project, what waits for the person now, and which tasks a check or a review sent back.

A chat has the command `/today`: it shows the day as a card and asks no agent. The server reads it as `GET /v1/today`; a bot or a session that leads tasks reads the same answer with the read-only tool `today`, under the same rights as `list_tasks`. It is also for a report in the morning or evening.

`GET /v1/today` takes an optional `project` and an optional `zone`, an IANA time zone name such as Europe/Paris; without one it uses this computer's. A day starts at local midnight and ends now, also on a day the clock changes. A zone it does not know is refused.

For each project it gives:

- what was merged or done today: id, title, when it ended, how long it took from opening to the end, and the size of its change when one was kept at its merge (files, lines added and lines removed);
- the inbox's entries that wait for the person now, with their reasons;
- how many tasks work now, and how many were opened today;
- the tasks a check or a review sent back to work today, how many times in all and how many by each, most often first.

Reviews and other link tasks are part of their task, not entries of their own. Each list has at most 50 entries, with its full count beside it.
