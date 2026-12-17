A 30px button for actions in the sheet's header, in dialogs and beside a field.

The consumer provides a text label (or an `aria-label` for an icon-only button) and the variant class: `pri`, `gho`, `dng`, or none for the default.

- Use one `pri` in a view, for the action that moves the work on: Done, Answer, Pair. When a view has Done or Answer, the message field's send button is quiet (`hov` fill, `mid` icon).
- The default is a `fill` button. `gho` has no fill, for Cancel and other quiet actions.
- Close is never a button in a view. It is an item of the More menu (`ic`, three dots), because a closed task cannot come back. Choosing it shows a `Notice` with the class `risk`, and only the `dng` button there closes the task.
- Use `dng` only to confirm a risky action, inside a `Notice` with the class `risk`. Its text is `onerr`. While it shows, hide the primary button it replaces.
- Add `sm` (26px) inside a table row and `ic` for a square icon button, which needs an `aria-label`.
- Don't disable a button without saying why nearby.
