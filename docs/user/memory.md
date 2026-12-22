# Memory and reflecting

Answers: what a bot remembers and in which files, how that changes, how reflecting is started or made automatic, how Dreaming tidies the memory, and how an older version comes back.

## The files

- The person's profile, `profile.md` in the home (`~/.operad`): every bot reads it, none changes it. The person writes it.
- The bot's own text, `memory/instructions.md` in the bot's folder: what the bot is for.
- Its main memory, `memory/index.md`: what it should always know.
- Its memory topics, files in `memory/topics/`: read only when a message names the subject or the bot looks for it. They are not the [topics](bots.md) of its chat.

A session starts with the profile, the bot's own text, its main memory and a list of its 32 newest memory topics. Each part has a size limit, `memoryCaps` in [Bots settings](settings-bots.md); what is over it is left out, and the text says so. Past chats are searched only when the bot does so.

## How memory changes

- The person clearly says to remember, change or forget something in the bot's chat: the bot writes it at once, with a note of when and from where it came.
- Anything else is a proposal: a question in the chat and the inbox that shows the changed lines, with **Apply** and **Do not apply**. A change turned down is refused if proposed again within 30 days.
- The bot's own text and its skills change only by proposals. No bot changes another bot's memory.
- A line that ends in `· until 2026-03-01` is removed the first time the bot reflects, or Dreaming starts for it, after that day.

## Reflecting

The bot reads its recent chats and proposes what to remember, beside the chat. It can change nothing by itself. This is not the [review](review.md) of a task.

- Start it with `/reflect` in the bot's chat, in the desktop app or on the iPhone. **Reflect now** in the bot's settings does the same; on the iPhone these are behind `⋯` in the bot's own chat, **Settings**.
- Let it start by itself with **Reflect automatically** there, `bots.<bot>.autoReview` in `bots.json`, default `false`. It then starts at most every 6 hours and 4 times a day, once 10 new messages came, at least 4 of them the person's, or when a message of the person has waited 3 days. It never starts while the bot is replying.

The bot's chat says `Reflection started: …`, then `Reflection ended: …` with the number of proposals, or `Reflection failed: …` with the reason. With no new message since the last time, no reflecting session starts; lines past their day are still removed.

## Dreaming

Once a night the bot looks at the memory it already has and proposes how to tidy it. Like reflecting it runs beside the chat and changes nothing by itself: the person applies each proposal or not.

- Turn it on with **Dreaming** in the bot's settings, in the desktop app or on the iPhone; `bots.<bot>.dreaming` in `bots.json`, default `false`.
- It runs at 03:30 in the time zone of the computer with the server. Nights missed while that computer slept or the server was stopped are made up once. It waits while the bot is replying or reflecting.
- It proposes at most 5 changes: merge what is there twice, put what is newer in place of what it replaced, turn "next week" into a date, move detail from a main memory near its size limit into a memory topic, put a memory topic long out of use to rest, mend a link that leads nowhere.
- It touches only the main memory and the memory topics.
- It does nothing on a night when the memory did not change and no file is at 80% of its size limit, or while a proposal it made before still waits for an answer.
- **Dream now** in the bot's settings runs it at once, also when nothing changed and the switch is off. It is refused while such a proposal waits.

The bot's chat says `Dreaming ended: …` with the number of proposals, or `Dreaming failed: …` with the reason. When there was nothing to propose it says nothing.

## When a chat grows long

When a bot's chat has used most of the agent's room for text, the agent shortens the older part, and the bot is given its memory again. The desktop app says so before, at 75% and at 90%, with **Save memory**: the bot then proposes what to keep. A bot on pi also gets one turn to save just before.

## Get an older version back

Ask the bot in its chat to show the backups of a file and restore one. Copies are in `memory-backups/` in the home: one before each change, at most 10 for a file and 100 in all, and one of each bot's memory for each of the last 14 days.

## When a bot does not remember

Its proposal may still wait in the inbox, or have been turned down. The file may be over its size limit. The thing may be in a memory topic whose subject the message did not name.
