# Scheduled tasks

Answers: how work that repeats or starts at a time is made, changed, paused and ended, and what happens when a time is missed.

Each run is a task of its own with its own chat.

## Make or change one

Ask a bot in its chat; the apps have no form for it. It is the bot's own work or a task in a project. The time is one of:

- once, at a date and time;
- on days of the week at a time, such as every day at 09:00 or Mondays and Wednesdays at 18:30, in the computer's time zone or in a named one.

To change the time, ask in the chat it came from. A repeating task asked for outside the person's own chats waits in the inbox until it is confirmed.

A bot's task works in the bot's folder and merges nothing. A project's task goes through the project's [checks](checks.md) and the rest.

## In the apps

They are on the **Tasks** page under the filter **Scheduled**, each with its rule, its next time and how its last run went. A press on the row opens the task's page with all its runs; in the desktop app the arrow on a row shows the latest ones.

- **Run now**, on the task's page and in the desktop app on its row too, starts a run at once. The next time does not move. It is off while the last run is still working.
- **Pause**, on the task's page, stops new runs until **Resume** there. Times that passed meanwhile are not made up.
- **Close**, in the `⋯` menu of the desktop app, ends it.

## When a time is missed

- The computer slept or the server was stopped: one run makes up for all missed times.
- The last run is still going: that time is skipped, and a line says so.

## How long runs are kept

An ended run is removed after 14 days with its chat and logs. The last run stays, and so does one with changes that were not committed. `keepRunsDays`, 7 to 14, changes the days: `bots.<bot>.keepRunsDays` in `bots.json` for a bot's tasks, `keepRunsDays` in `.operad/project.json` for a project's.
