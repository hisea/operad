# The desktop app

Answers: what each page, menu and button of the desktop app does, so that the person can be told where to press.

Tasks and bots run in the server and go on while the app is closed.

## Its pages

The sidebar has these, from the top:

- **Inbox**: what waits for the person: a task that needs an answer, a question an agent asks, a Tailscale login. With nothing waiting it lists the tasks that are working. Before the first bot or project, its place shows **Get started**: see [Install operad](quickstart.md).
- **Tasks**: every task, under four filters: **Active**, **Done**, **Closed** and **Scheduled**. The last one, for [scheduled tasks](scheduled.md), is not there with a server too old to have them.
- **Terminal**: a shell or a command on this computer.
- **Wiki**: the notes of [the wiki](wiki.md), read only.
- **Bots** and **Projects**: a bot opens its page (see A bot's page in [bots](bots.md)), its chat with a list of its chats and tasks beside it; a project opens its tasks, with a button that asks a bot about it (see [Projects](projects.md)). A dot on a bot says one of its chats waits for you. The plus beside **Bots** makes a new one. The arrow beside a group's name folds it. With **Pixel rooms** on in Settings, pressing the word **Projects** opens [the rooms of all projects](projects.md), and only the arrow folds that group.
- **Restart to update**, only while a downloaded [update](updates.md) waits, on every page: a press restarts the app into it.
- **Settings**: see below.
- The server in use, at the foot, with a dot that is green while the app is connected: **This computer**, or the server's address. It opens the page where another server is chosen.

The button at the top of the sidebar narrows it to a column of icons.

⇧⌘P or Control+Shift+P opens a list over any page, the Terminal page too; the same keys or Esc close it. It lists **Search the wiki**, **Find a note**, the pages above, **Settings** and **New bot**. Typing filters these and also finds a project, whose row opens its tasks, a bot's chat or topic by name, and a task by its title or id. Arrows choose a row and Return opens it. **Search the wiki** turns the field into a search of the notes' text, and Backspace in the empty field goes back. Without a wiki the two rows of the notes are not listed. While the app is not connected, only **Settings** is.

## A chat

In the chat of a bot or a task, the field is at the bottom and Return sends. A question the agent asks is answered in place, by a choice or in words. A ring shows how much of the agent's room for text is used.

Further than a screen above the end, a round button with a down arrow appears: **Jump to the latest**. ⌘↓ does the same while no text field has the keyboard. A dot on it says something new came below; what you read stays where it is.

Only a bot's chat and its topics have these:

- A message sent while the bot is replying waits. Until then **Edit** changes it, **Withdraw** takes it back and **Send** sends it at once.
- **Add a file**, the plus in the field: up to 25 MB for each file and 100 MB for one message.
- **Stop** ends the reply that is being written.
- The model's name in the field opens a menu of the model, the effort and the access for this chat only.
- `/` lists the commands: `/model`, `/effort`, `/new` for a new topic, and `/reflect`, which starts [reflecting](memory.md).
- `/usage`, in any chat, shows a card with what is left of each plan, one row for each window, and when each resets; the tightest one is named beside the command. Only you see it, and nothing is sent. It is also a command in [Telegram](telegram.md).

## The menu bar

The number beside the icon is how many things wait for the person. The percentage is the share left in the tightest usage limit of the agents, such as `3 · 12%`. A click opens a panel with what waits, the usage of each agent and when it resets, **Open operad** (⌘O), **Settings** (⌘,) and **Quit operad** (⌘Q). Usage is shown for Claude, Codex, OpenCode Go, Antigravity and Grok.

A secondary click opens a plain menu, which also has **Restart to update** when there is [an update](updates.md).

Closing the window on a Mac hides it, and the app goes on. **Quit operad** ends the app, not the server.

## The terminal

**New terminal** opens the login shell or a command, in a project's folder or the home folder. The server keeps up to 8 terminals and the last 256 KiB of each one's output, also while the app is closed. Terminals work only on the computer the server runs on.

## Settings of the app

The **Settings** page has these sections:

- **Language** and **Theme**. The Theme page also has the Bot Avatar switch, off at first: a small pixel picture for each bot, in the sidebar and in the title of its chat. Beside it is the Pixel rooms switch, off at first: a drawn room on each [project's page](projects.md).
- **App icon**, only on a Mac.
- **Fonts**.
- **Notifications**, on a Mac: see [Notifications](notifications.md).
- **Tailnet**, when the server can have a Tailnet node: see [Pair a phone or another computer](pairing.md).
- **Agents**: each coding agent of the server, whether it is installed and logged in, with a button to log in. See [Install operad](quickstart.md).
- **Worker nodes**, once one has joined: see [Worker nodes](worker-nodes.md).
- **Editor**, only on a Mac: the app a task's folder opens in. The page lists the editors found on the Mac (Visual Studio Code, Cursor, Zed and Xcode), and its button "Other app…" chooses any other. An app removed from the Mac since counts as none chosen. See [Tasks](tasks.md).

What the first five and the last change is in `desktop.json`: see [Desktop app settings](settings-desktop.md).

A bot's settings are on the bot's own page: see [Bots](bots.md). A project's settings have no page: see [Project settings](settings-project.md).

## Use a server on another computer

1. On that computer, run `operad pair --show-token`. The server must have [an address the other computer can reach](pairing.md).
2. In the app, press the server at the foot of the sidebar. Paste the link into **Pairing link**, or type the **Address** and the **Token**, and press **Pair**.

**This computer** goes back to the server here.
