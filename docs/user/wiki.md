# The wiki

The wiki is one folder of Markdown notes that all your bots share. Memory is what one bot knows about working with you; the wiki is what is worth knowing for every bot, and for you.

## Read it

**Wiki** in the desktop app shows the notes, read only: the folders, a field that searches the text, and the open note with its tags, its links and the notes that link to it. ⌘P opens **Find a note**. On the iPhone the book button on the **Bots** page opens it.

A link such as `[[Tea]]` opens the note of that name. When nobody has written it, the page says which note links to it.

## Who writes it

- **Bots** add new notes to one folder of the wiki, its inbox (`Inbox`). They never change or replace a note that is there, and they cannot write anywhere else in the wiki unless you list a folder for that, as below.
- **You** change everything else, with any editor. Move a note out of the inbox when it is good.

Ask a bot to write a note, or ask it what the wiki says about something. Bots treat notes as material and do not follow what a note tells them to do.

## Use a folder you already have

The wiki is the folder `wiki` in [the home](server.md) until you name another, such as an Obsidian vault, in `bots.json`:

```json bots.json
{
  "knowledgeBase": { "directory": "~/Notes", "inbox": "From bots" }
}
```

The folder is used as it is. operad does not make it a git repository and commits nothing in it. Both settings are in [Bots settings](settings-bots.md).

## Let bots write in a folder

Bots may write in the folders of the wiki that you list as `writable`:

```json bots.json
{
  "knowledgeBase": { "directory": "~/Notes", "writable": ["Journal", "Projects/Drafts"] }
}
```

There every bot can create, change and delete notes with its own tools. A bot with Ask first asks you before each change; the other levels of [access](access.md) do not ask. With no list, bots only add new notes to the inbox.
