Four short bars that show how far a task has come: prepare, work, check, merge. It is the one mark only operad has.

The consumer provides how many steps are finished, which step the task is on and whether that step failed, and an `aria-label` with the state in words.

- Finished bars are `done` (`past`), the current bar is `now` (the `step` color), the rest are `faint`.
- A failed step is `bad`: `err`, and broken in the middle, so it does not depend on color.
- A queued task has four `faint` bars; a task that is done has four `past` bars. A task waiting for acceptance is on the last step.
- Put the state in words beside the bars or in the same row. Never show the bars alone.
- One bar is `step-w` by `step-h`, 3px apart. In an id chip a bar is 7px wide and the gap is 2px; in the menu bar's list it is 12px.
- Nothing in the bars moves here. In the app, the current bar of a task an agent or the check is running pulses (opacity 1 to 0.4 and back, 1.6 s, ease-in-out); a bar that waits, is queued or failed stays still, and with reduced motion nothing pulses.
