# The iPhone app

Answers: how the iPhone app is installed and connected, what it can do, what only the desktop app can, and its settings.

## Install and connect it

There is no App Store version. It is built from the repository's `ios` folder on a Mac with Xcode; the steps are in that folder's README.

To connect it, run `operad pair` on the computer with the server and scan the code, or type the address and the token below the camera. The phone needs an address it can reach: see [Pair a phone or another computer](pairing.md). With a `.ts.net` address, **Tailnet node** shows on **Pair** too: switch it on and press **Log in** there.

## Its pages

- **Inbox**: what waits for the person. An open item can be read, answered or ended with **Done**.
- **Tasks**: every task, under the filters **Active**, **Done**, **Closed** and **Scheduled**. A task's page has **Done** and **Run checks again** above the message field, and **Move to front** and **Close** in the `⋯` menu, each when it can be used.
- **Bots**: each bot's page: its chat, tasks, topics and scheduled tasks (see A bot's page in [bots](bots.md)). The book button opens the **Wiki**.
- **Projects**: a project opens its tasks. The button at the top right asks a bot about it (see [Projects](projects.md)).
- **Settings**: the server in use, the language, the theme, the app's icon, the text size, the Tailnet node and **Unpair**.

Further than a screen above the end of a chat, a round button with a down arrow takes you to the latest; a dot on it says something new came below.

A bot's chat takes files. The ring beside **Add a file** opens the model, the effort and the access for this chat only; a chevron stands there when the agent does not say how much of its room is used. `/` lists the commands `/model`, `/effort`, `/new` and `/reflect`, which starts [reflecting](memory.md). `/usage`, in any chat, shows what is left of each plan, window by window, and when each resets; only you see the card, and nothing is sent. **Settings** in the `⋯` menu of a bot's own chat has its **Memory**: **Reflect automatically**, **Dreaming** and the buttons that start each now.

## Only in the desktop app

Remove a bot, make a bot (but for the first one, see [Projects](projects.md)), change a bot's settings other than **Memory**, close a scheduled task, use a terminal, get notifications.

## Settings on the phone

They have no file: the phone keeps them. Each counts at once.

- **Language**: **Follow the system** (the default), **English** or Simplified Chinese. It counts on every page at once and stays chosen after a restart. With **Follow the system** the phone's language decides: Simplified Chinese or English for every other language.
- **Theme**: Light, Dark, Paper or Paper dark.
- **App icon**: Light, Dark, Paper or Paper dark; Dark unless another is chosen, whatever the theme. iOS shows a message of its own after each change. If iOS refuses, the earlier one stays chosen.
- **Size**, under **Fonts**: smaller or larger text. Until one is chosen, the text follows the size set in iOS; **Follow the system** goes back to that.
- **Tailnet node**: reach the server from anywhere through Tailscale, without the Tailscale app. It stops when the app goes to the background and starts again on return. Switch it on and press **Log in** once: in **Settings**, or on **Pair** for a phone that is not paired yet.
- **Unpair**: leave this server. The app deletes the token.
