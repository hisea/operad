# The desktop app

The desktop app shows what the server on your computer does. The server does the work: tasks and bots go on while the app is closed.

## Its pages

The sidebar opens these:

- **Inbox**: what waits for you. A task that needs your answer, a question an agent asks, and a Tailscale login. With nothing waiting it lists the tasks that are working.
- **Tasks**: every task, under three filters: **Active**, **Done** and **Closed**.
- **Scheduled**: tasks that start at a time or repeat. See [Scheduled tasks](scheduled.md).
- **Terminal**: a shell or a command on this computer.
- **Wiki**: the notes your bots write, read only. See [The wiki](wiki.md).
- **Bots** and **Projects**: each opens its own chat. Under a bot are its topics.
- **Help**: this manual, read only.
- **Settings**: language, theme, fonts, notifications, the Tailnet node and worker nodes.

The sidebar can be hidden to a row of icons. In a narrow window the list and the open item take turns, with a button to go back.

## A chat

Bots, projects and tasks share one chat page.

- Write in the field at the bottom and press Return. A message sent while the agent is still replying waits, and you can edit or withdraw it until then.
- Add files with **Add a file**: up to 25 MB for each file and 100 MB for one message.
- **Stop** ends the reply that is being written.
- A question the agent asks is answered in place, by a choice or in your own words.
- A ring shows how much of the agent's context is used.
- Type `/` in the field for the commands: `/model` and `/effort` choose what the agent runs with, and in a bot's chat `/new` opens a new topic and `/review` starts a [review of its memory](memory.md).

Links in an agent's message are not opened by a press.

## The menu bar

The number beside the icon is how many things wait for you, and the percentage is the share left in the tightest usage limit of your agents, such as `3 · 12%`. A click opens a panel with what waits, the usage of each agent and when it resets, **Open operad** (⌘O), **Settings** (⌘,) and **Quit operad** (⌘Q). Usage is shown for Claude, Codex, OpenCode Go, Antigravity and Grok.

A secondary click opens a plain menu instead. That is also where **Restart to update** is, when there is [an update](updates.md).

On a Mac, closing the window hides it, and the app goes on following the inbox. **Quit operad** ends the app, not the server.

## The terminal

**New terminal** opens your login shell or a command, in a project's folder or your home folder. The server keeps up to 8 terminals and the last 256 KiB of each one's output, also while the app is closed. Terminals work only on the computer the server runs on.

## Settings of the app

The **Settings** page changes them, and each has a place in the app's own settings file: see [Desktop app settings](settings-desktop.md). To look different from the four built-in themes, import [a theme file](settings-theme.md) or a VS Code theme.

## Use a server on another computer

The app can use a server elsewhere. Choose **Pair**, and paste the link that `operad pair` shows there, or type the address and the token: see [Pair a phone or another computer](pairing.md). **This computer** goes back to the server here.
