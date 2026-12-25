# Projects

Answers: how a git repository is added to operad, removed, renamed or moved, where its settings and its brief are, and what its page shows.

## Add or remove one

Ask a bot: "add my repository in `~/Code/greeter`". It proposes the folder, the test command and the agent that writes the code. Nothing happens until the person chooses **Add**. The folder must be the top of a git repository with at least one commit. A settings file that is already there is kept.

Adding writes the name and folder in `projects.json` in the home (`~/.operad`) and the settings in `.operad/project.json` in the repository. operad does not commit that file.

To remove one, ask a bot too. The folder and its files stay. A project with a task that has not ended is not removed.

## Its settings

`.operad/project.json` in the repository; no page of the apps shows it. The server takes a change at once, without a restart:

```json .operad/project.json
{
  "prepare": ["bun install"],
  "checks": ["bun test"],
  "queues": {
    "default": { "agents": ["claude"], "places": 2 }
  }
}
```

With no file, a project has one queue, `default`, that runs one task at a time, with the agents named in `agents.json`; a file that names none means claude, pi and codex. With no `agents.json`, those of claude, pi, codex, grok and agy that are installed and logged in work on it; see [Agents and queues](queues.md). It has no checks, and each task waits for the person to accept it.

To change a setting, a person asks their bot in the app. Every field, and what only the person may change, is in [Project settings](settings-project.md).

## Its page

Opening a project, on either app, shows its tasks: the Tasks page of that project alone. A project has no chat. Tasks are opened by a [bot](bots.md) or by [an agent session](lead.md).

To ask a bot about the project, press the button at the top that names it, or **Ask a bot** and choose one when there are several. The bot's Main chat opens with "About greeter: " (the project's name) in the message field; write the rest and send it. What was already written there is kept, after those words. With no bot, both apps offer **New bot** while the project has no task. On the iPhone it opens a page with the name, the agent, the model, the effort, the access, the folder and the skills; **Create** makes the bot and opens its page.

With **Pixel rooms** on in Settings (the desktop app only; off at first), a small button named **Pixel rooms** stands at the top of the page. It opens the project's room page: the project drawn as a room, with its name on a sign. The room is as large as the window lets it be, and follows the window when you resize it.

- A person at a desk for each agent that runs right now, four at most; the agent that reviews sits at the whiteboard. A press on a person opens the task it works on.
- A desk with nobody and a progress bar: a step that only runs commands, such as checks or a merge. A press opens its task.
- A pile by the door: the tasks that are queued.
- A folder on the counter with a bell: a task waits for you to accept it, or an agent asks you something.
- A folder on the floor: a task is pending and its last step failed.

Under the room a line says how many tasks are Queued, Working and Pending. A project with no task says "No task yet". A press on the sign, a pile, or the folders and the bell opens the project's page. With the system's reduced motion the people sit still.

With the switch on, pressing the word **Projects** in the sidebar opens a page with the room of every project, in the sidebar's order, side by side where the page is wide enough. A press on a person opens its task. A press on a sign, a pile, or the folders and the bell opens that project's room page. From the keyboard, Tab reaches each sign and each person. With no project the page says "Nothing here". The sidebar narrowed to icons has no word **Projects**, so widen it first.

## The brief

What every agent of the project is told first: `work.md` for work and `review.md` for reviews, in the project's `.operad/brief/` folder. operad writes a first version when there is none. A change counts for tasks opened after it.

## Rename or move one

Not by hand in `projects.json`: tasks and chats would stay behind. Run `operad serve stop`, and before the folder is moved:

```sh
operad serve rename-project <old name> <new name> --path <new folder>
```

It copies the data first, and prints the steps that are left, such as moving the folder itself.
