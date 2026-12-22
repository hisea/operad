# The iPhone app

The iPhone app shows the same bots, projects, tasks and chats as the desktop app. It talks to your own server and to nothing else.

## Install it

There is no App Store version yet. Build it from the repository's `ios` folder on a Mac with Xcode; the steps are in that folder's README. The folder holds two versions of the app. This page describes the newer one, built with Native Shell; the older one has the same tabs, and only the Tailnet node and **Unpair** in its settings.

## Pair it

Run `operad pair` on the computer with the server and scan the code with the app, or type the address and the token below the camera. The app keeps them only after the server answered. Which address to use, at home and away, is in [Pair a phone or another computer](pairing.md).

## Its pages

- **Inbox**: what waits for you. Open an item to read it, answer it or press **Done**.
- **Bots**: each bot's chat and its topics. The book button opens the **Wiki**.
- **Projects**: each project's **Chat** and **Tasks**.
- **Tasks**: every task, under the filters **Active**, **Done**, **Closed** and **Scheduled**. A task's page has **Done** and **Run checks again** above the message field, and **Move to front** and **Close** in the `⋯` menu, each when it can be used.
- **Settings**: the server in use, the theme, the text size, the Tailnet node and **Unpair**.

A bot's chat has the files, the menu of the model and the commands `/model`, `/effort` and `/new` that [the desktop app](desktop.md) has. `/review` is not on the iPhone yet, although the list of commands shows it: start a review in the desktop app. An https link in a message opens in the browser.

You make a bot, change its settings and close a scheduled task in the desktop app; the iPhone app cannot do these yet. This manual is not in it yet either. Ask a bot from the phone instead: it can read these pages.

## Settings on the phone

- **Theme**: Light, Dark, Paper or Paper dark.
- **Size**, under **Fonts**: smaller or larger text. Until you choose one, the text follows the size set in iOS; **Follow the system** goes back to that.
- **Tailnet node**: reach the server from anywhere through Tailscale, without the Tailscale app. It runs inside this app, stops when the app goes to the background and starts again when you return. Switch it on and press **Log in** once.
- **Unpair**: leave this server. The app deletes the token.

The language is the phone's: Simplified Chinese, or English for every other language.
