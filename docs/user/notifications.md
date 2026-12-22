# Notifications

Answers: how the Mac's notifications are turned on, what they tell, and why one may not come.

Turn them on in the desktop app: **Settings**, **Notifications**. They are off at first, and macOS asks once whether to allow them. The setting is `notifications` in `desktop.json`: see [Desktop app settings](settings-desktop.md).

## What is told

- a task that waits for the person, with its title and the reason;
- a question an agent asks, under the name of its task or bot;
- a Tailscale login that is needed.

A press opens the task or the chat. The number on the Dock icon is how many things wait.

## Why one did not come

- The task started, finished or was merged by itself: that needs nothing from the person and is not told.
- The thing waited already when the app started.
- The app was in front with the inbox or that chat open.
- More than three came at once: three are shown, and one line for the rest.
- It was answered elsewhere, on the phone or in Telegram: its notification is taken away.
- The app was not running. Its window may be closed, but **Quit operad** ends notifications.
- macOS does not allow them: a line under the switch says so. Allow operad in System Settings.
- The app runs from source: they work only in the packaged app.

The iPhone app has no notifications yet. [Telegram](telegram.md) sends what waits in the inbox to the phone.
