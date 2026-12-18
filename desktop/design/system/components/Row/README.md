A list row in the Inbox or in a project: a title, what it waits for, the time and the task's `Steps`.

The consumer provides a one-line title (it truncates), a line of at most two lines, a short time and the steps.

- The row sits on `ground`, in the list column, with no border and no line between rows; 2px separate them. Hover is `hov`.
- The selected row is `on`: a 4% `ink` tint with a 1px `edge` outline. Hover is a 3% tint with no outline, so the two cannot be confused. A running task never changes the row's ground: the steps show it.
- No lines between rows. Rows are 10px apart, which is more than any gap inside a row.
- The second line says what the person is asked, or why the task waits, in `mid`. Don't repeat the state as a tag.
- A queued task has no second line; the words beside its steps name the task it waits for.
