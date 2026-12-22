# Memory and its review

## What a bot remembers

A bot's memory is a few Markdown files you can read:

- **Your profile**, `profile.md` in [the home](server.md): who you are and what you prefer. Every bot reads it and none changes it. You write it.
- **The bot's own text**, `memory/instructions.md` in the bot's folder: what the bot is for and how it works.
- **Its main memory**, `memory/index.md`: what it should always know.
- **Its memory topics**, files in `memory/topics/`: one subject each, read only when a message names the subject or the bot looks for it.

A bot starts each session with your profile, its own text, its main memory and a list of its 32 newest memory topics. Each part has a size limit, `memoryCaps` in [Bots settings](settings-bots.md); what is over the limit is left out, and the text says so.

Memory topics are files. They are not the [topics](bots.md) of a bot's chat.

A bot also searches its past chats when it needs them. It does not read them by itself.

## How memory changes

- **You say so.** Tell the bot in its chat to remember, change or forget something, and it writes that at once. Each line written so ends with a note of when and from where it came.
- **The bot proposes.** Anything else is a question in its chat and the inbox that shows the changed lines, with **Apply** and **Do not apply**. A change you turned down is not proposed again for 30 days.

Changes to the bot's own text and to its skills are always proposals. A bot never changes another bot's memory.

Before a file changes, a copy is kept in the home's `memory-backups/` folder: at most 10 for a file and 100 in all. There is also one copy of each bot's memory for each of the last 14 days. To get an older version back, ask the bot in its chat to show the backups of a file and restore one.

A line of memory that ends in `· until 2026-03-01` is removed by the first review after that day.

## When the chat grows long

An agent has room for only so much text. When a bot's chat has used most of it, the agent shortens the older part. The desktop app tells you before that happens, at 75% and at 90%, with **Save memory**: the bot then proposes what to keep. A bot on pi also gets one turn to save by itself just before. After the chat was shortened, the bot is given its memory again.

## Review

A review reads the bot's recent chats and proposes what to remember. It runs beside the chat and can change nothing by itself.

- **Review now** in the bot's settings in the desktop app, or `/review` in its chat there, starts one. The iPhone app cannot start one yet.
- **Review automatically**, there too, lets the server start them. It is off until you turn it on. A review then starts at most every 6 hours and 4 times a day, once 10 new messages came, at least 4 of them yours, or when a message of yours has waited 3 days. It never starts while the bot is replying.

The bot's chat says when a review starts and when it ends.
