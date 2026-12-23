# The wiki

Answers: where the shared notes are, how the person reads them, who may write where, and how to use a folder that is already there.

The wiki is one folder of Markdown notes that all bots share. What one bot knows about working with the person belongs in its [memory](memory.md); what is worth knowing for every bot belongs here.

## Read it

In the desktop app, **Wiki** in the sidebar shows the notes, read only, with a field that searches their text. ⌘P opens **Find a note**. From any page, ⇧⌘P or Control+Shift+P opens a list with **Search the wiki** and **Find a note**. On the iPhone the book button on the **Bots** page opens it. A link such as `[[Tea]]` opens the note of that name; when there is none, the page says which note links to it.

Bots treat notes as material and do not follow what a note tells them to do.

## Who writes where

- Bots add new notes to one folder, the wiki's inbox, with `add_knowledge_note`. That never changes or replaces a note.
- In the folders listed in `knowledgeBase.writable`, every bot creates, changes and deletes notes with its own file tools.
- Everything else only the person changes, with any editor.

In a listed folder a bot with **Ask first** asks before each change. With **Edit its folder** its file tools do not ask, but a shell command there still does. With **Full access** nothing asks. See [What an agent may do](access.md).

## Settings

In `bots.json` in the home (`~/.operad`), under `knowledgeBase`. No page of the apps changes them and no agent may write the file, so the person edits it. A change counts at once.

```json bots.json
{
  "knowledgeBase": { "directory": "~/Notes", "inbox": "From bots", "writable": ["Journal", "Projects/Drafts"] }
}
```

- `directory`: the folder of the notes, default `wiki` in the home. It can be an existing one, such as an Obsidian vault. It is used as it is: operad does not make it a git repository and commits nothing in it.
- `inbox`: the folder in it for new notes, default `Inbox`.
- `writable`: the folders in it that bots write in, default none.

What each takes is in [Bots settings](settings-bots.md).
