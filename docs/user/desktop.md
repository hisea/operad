# The desktop app

The desktop app shows what the server on your computer does. The server does the work: tasks and bots go on while the app is closed.

## Its pages

The sidebar has these, from the top:

- **Inbox**: what waits for you. A task that needs your answer, a question an agent asks, and a Tailscale login. With nothing waiting it lists the tasks that are working.
- **Tasks**: every task, under four filters: **Active**, **Done**, **Closed** and **Scheduled**. The last one has the tasks that start at a time or repeat: see [Scheduled tasks](scheduled.md). It is not there with a server too old to have them.
- **Terminal**: a shell or a command on this computer.
- **Wiki**: the notes your bots write, read only. See [The wiki](wiki.md).
- **Bots** and **Projects**: each opens its own chat, with its tasks in a list beside it. The plus beside **Bots** makes a new one. Under the open bot are its [topics](bots.md).
- **Help**: this manual, read only.
- **Settings**: see below.
- The server in use, at the foot, with a dot that is green while the app is connected: **This computer**, or the server's address. It opens the page where you choose another server: see the end of this page.

The button at the top of the sidebar narrows it to a column of icons. In a narrow window the list and the open item take turns, with a button to go back.

## A chat

Bots, projects and tasks share one chat page.

- Write in the field at the bottom and press Return.
- A question the agent asks is answered in place, by a choice or in your own words.
- A ring shows how much of the agent's context is used.

A bot's chat and its topics have more:

- A message sent while the bot is still replying waits. Until then you can **Edit** or **Withdraw** it, or **Send** it at once.
- **Add a file**, the plus in the field, adds files: up to 25 MB for each and 100 MB for one message.
- **Stop** ends the reply that is being written.
- The model's name in the field opens a menu to choose the model, the effort and the access for this chat only.
- Type `/` for the commands: `/model` and `/effort` choose what the agent runs with, `/new` opens a new topic, and `/review` starts a [review of the bot's memory](memory.md).

Links in an agent's message are not opened by a press.

## The menu bar

The number beside the icon is how many things wait for you, and the percentage is the share left in the tightest usage limit of your agents, such as `3 · 12%`. A click opens a panel with what waits, the usage of each agent and when it resets, **Open operad** (⌘O), **Settings** (⌘,) and **Quit operad** (⌘Q). Usage is shown for Claude, Codex, OpenCode Go, Antigravity and Grok.

A secondary click opens a plain menu instead. That is also where **Restart to update** is, when there is [an update](updates.md).

On a Mac, closing the window hides it, and the app goes on following the inbox. **Quit operad** ends the app, not the server.

## The terminal

**New terminal** opens your login shell or a command, in a project's folder or your home folder. The server keeps up to 8 terminals and the last 256 KiB of each one's output, also while the app is closed. Terminals work only on the computer the server runs on.

## Settings of the app

The **Settings** page has these sections:

- **Language**, **Theme** and **Fonts**.
- **Notifications**, on a Mac: see [Notifications](notifications.md).
- **Tailnet**, when the server can have a Tailnet node: see [Pair a phone or another computer](pairing.md).
- **Worker nodes**, once one has joined: see [Worker nodes](worker-nodes.md).

The first four are kept in the app's own settings file: see [Desktop app settings](settings-desktop.md). To look different from the four built-in themes, import [a theme file](settings-theme.md) or a VS Code theme.

## Use a server on another computer

The app can use a server elsewhere. Press the server at the foot of the sidebar. Paste the link that `operad pair --show-token` prints there into **Pairing link**, or type the **Address** and the **Token**, and press **Pair**: see [Pair a phone or another computer](pairing.md). **This computer** goes back to the server here.
