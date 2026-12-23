# Telegram

Answers: how Telegram is connected, who may write to which bot, what comes there, and what to look at when nothing does.

A private chat with the Telegram bot is the same chat as the operad bot's chat in the apps.

## Set it up

1. In Telegram, the person writes to [BotFather](https://t.me/BotFather) and makes a bot with `/newbot`. The token must be used by no other program: Telegram gives each message to one program only.
2. The token goes in `secrets/telegram.json` in the home (`~/.operad`), which only the person's account may read. Make the file, then have the person write `{ "token": "<the token>" }` in it with an editor, not in a chat:

   ```sh
   mkdir -p ~/.operad/secrets && chmod 700 ~/.operad/secrets
   touch ~/.operad/secrets/telegram.json && chmod 600 ~/.operad/secrets/telegram.json
   ```

3. `telegram.json` in the home names the Telegram user ids that may write, and the id of the bot they talk to (its key in `bots.json`):

   ```json telegram.json
   { "users": [123456789], "bot": "ada" }
   ```

4. Run `operad serve restart`. Changes to either file count only after that.
5. The `telegram` line of `operad doctor` says whether it is connected. A message to the bot gets 👀 when it arrived, and then the reply.

## What it does

- Messages from the listed users go to the bot. Everyone else and every group is ignored.
- Files go with the message, up to 20 MB each.
- `/queues`, `/today`, `/doctor` and `/usage` are answered by the server as text, in your own chat only; they go to no bot. `/usage` says what is left of each plan and when each resets.
- What waits in the inbox comes as a message. A question with choices has a button for each; a reply to the message answers in words.
- When topics are turned on for the Telegram bot, each one is [a topic of the operad bot](bots.md). A topic made in the app appears in Telegram too. Closing one in the app does not close it there.

To disconnect, delete `secrets/telegram.json` and restart the server.

## When it does not work

- `telegram: off; no token is set`: `secrets/telegram.json` is not there or has no token.
- `telegram: on, not connected: …`: the words after it are Telegram's. A conflict means that another program uses the same token.
- The bot does not answer: the user id is not in `users`, or the server was not restarted.

The fields are in [Server settings](settings-server.md).
