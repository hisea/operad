# Telegram

With Telegram connected, you talk to a bot in a private chat there, and what waits in the inbox comes to you as a message. It is the same chat as in the apps.

## Set it up

1. In Telegram, write to [BotFather](https://t.me/BotFather) and make a new bot with `/newbot`. Use a token no other program uses: Telegram gives each message to one program only.
2. Put the token in the file `secrets/telegram.json` in [the home](server.md). The folder and the file must be readable only by you:

   ```sh
   mkdir -p ~/.operad/secrets && chmod 700 ~/.operad/secrets
   touch ~/.operad/secrets/telegram.json && chmod 600 ~/.operad/secrets/telegram.json
   ```

   Then write this in it with an editor:

   ```
   { "token": "<the token>" }
   ```

3. Name the Telegram chats that may write, and the bot they talk to, in `telegram.json`. The number is your Telegram user id:

   ```json telegram.json
   { "users": [123456789], "bot": "ada" }
   ```

4. Restart the server with `operad serve restart`, and look at the `telegram` line of `operad doctor`.
5. Write to your bot in Telegram. It answers with 👀 when the message arrived, and then with the bot's reply.

`bot` is the bot's id, its name in `bots.json`. Both settings are in [Server settings](settings-server.md).

## What it does

- **Messages** from a chat in the list go to the bot. Everyone else is ignored, and so are groups.
- **Files** you send go with the message, up to 20 MB each. Several sent together are one message.
- **The inbox** comes as short messages: a task that waits, or a question. A question with choices has a button for each. Reply to the message to answer in your own words.
- **Topics**: when topics are turned on for your bot in Telegram, each one is [a topic of the bot](bots.md) with a chat of its own. A topic you make in the app appears in Telegram too. Closing one in the app does not close it there.

Without a token Telegram is off, and nothing is sent. To disconnect, delete `secrets/telegram.json` and restart the server.
