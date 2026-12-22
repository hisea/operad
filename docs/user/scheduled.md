# Scheduled tasks

A scheduled task starts at a time you name, once or again and again. Each run is a task of its own, with its own chat, so you can open it and answer it like any other.

## Make one

Ask a bot: "every weekday at 9, tell me what changed in my mail" or "on Monday at 8, update the packages". There is no form for it. It can be work of the bot's own or a task in a project.

The time can be:

- once, at a date and time;
- on days of the week at a time, such as every day at 09:00 or Mondays and Wednesdays at 18:30, in the computer's time zone or in one you name.

A repeating task that was asked for outside your own chats waits in the inbox until you confirm it.

A bot's task works in the bot's folder and merges nothing. A project's task goes through the project's [checks](checks.md) and the rest, as any task does.

## The Scheduled page

**Scheduled** lists each one with its rule, its next time and its latest runs.

- **Run now** starts a run at once. The next time does not move. It is off while the last run is still working.
- **Pause** stops new runs until **Resume**. Times that passed meanwhile are not made up.
- **Close**, in the menu, ends it.

To change the time, ask in the chat it came from.

## When a time is missed

- The computer slept, or the server was stopped: one run makes up for all the missed times.
- The last run is still going: that time is skipped, and a line says so.

## How long runs are kept

Runs that ended are removed after 14 days, with their chats and logs. The last run always stays, and so does one with changes that were not committed. You can choose 7 to 14 days with `keepRunsDays`, for a bot in [Bots settings](settings-bots.md) and for a project in [Project settings](settings-project.md).
