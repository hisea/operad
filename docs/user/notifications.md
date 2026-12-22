# Notifications

On a Mac, the desktop app can show a notification when something new waits for you. Turn it on in **Settings** under **Notifications**; it is off at first. macOS asks once whether to allow it.

## What you are told

- a task that waits for you, with its title and the reason;
- a question an agent asks, under the name of its task or bot;
- a Tailscale login that is needed.

A press opens the task or the chat. The number on the Dock icon is how many things wait.

You are not told when a task starts, finishes or is merged by itself: nothing is needed from you then.

- What already waited when the app started is not told one by one.
- Nothing is shown while the app is in front with the inbox or that chat open.
- When many come at once, you see three, and one line for the rest.
- Something you answered elsewhere, on the phone or in Telegram, takes its notification away.

The app must be running; its window may be closed. After **Quit operad** there are no notifications.

When a line under the switch says that notifications are off in System Settings, allow them there for operad. They work only in the packaged app.

The setting is `notifications` in [Desktop app settings](settings-desktop.md).

## Elsewhere

The iPhone app has no notifications of its own yet. [Telegram](telegram.md) sends what waits in the inbox to your phone.
