A 30px item in the sidebar: a 16px icon with a thick stroke, a label and, for the Inbox, a count.

The consumer provides the icon, the label and the count.

- Items are `weak` so that the sidebar stays behind the work. The current page is `on`: `hov` fill, `ink` text, weight 500, and one stroke of its icon in `now`.
- One item is `on` at all times. A task opened from Tasks keeps Tasks `on`; opened from the Inbox or a project, that page stays `on`. A click on the item that is `on` goes back to its page.
- Only the Inbox shows a count, because only it waits for the person. The count is plain `ink` text, not a badge, and it goes away at zero.
- Group labels (Projects, Bots) use `op-group`: sentence case, 12px, `weak`.
- In a narrow window the sidebar is `sidebar-icon` wide, shows icons only, and a `now` dot replaces the count.
