# Theme files

Answers: how a theme of the desktop app is written and added, why one is refused, and every token with the values it takes.

The desktop app has four themes: Light, Dark, Paper and Paper dark. **Settings**, **Theme** chooses one for when the system is light and one for when it is dark. **Import a theme…** adds a `.tokens` file or a VS Code theme.

A theme file is JSON in the W3C Design Tokens format, named `<id>.tokens`, in the folder `themes` beside [desktop.json](settings-desktop.md). The easiest one starts from a built-in theme and names only what it changes:

```json mine.tokens
{
  "$extensions": { "io.operad.desktop": { "name": "Mine", "extends": "light" } },
  "color": {
    "now": { "$value": "#0a6b5e" }
  }
}
```

Which tokens a theme must give:

- **With `extends`**, only the ones it changes. Every other token is the one of the built-in theme it names. A file named after a built-in theme, such as `light.tokens`, starts from that theme without saying so.
- **Without it**, all of them but three: `color.menu` is then the theme's `color.lift`, `surface.menu` its `surface.lift`, and `shadow.card` its `shadow.lift`.

A theme is checked before it is used. It is not used, and the app says why, when a token is still missing after that, when it names a token that does not exist or gives one a value it does not take, or when its text is hard to read on its ground.

`<token>` stands for any single value below, such as `color.now`, and `<group>` for any of the groups that hold them. What a `<color>`, a `<font family>`, a `<size>`, a `<number>` and a `<shadow>` can be is at the end of the list.

<!-- settings: desktop/theme.schema.json -->

- `$schema` (text; no default): The address of this file's JSON Schema, for an editor. It changes nothing in operad.
- `$description` (text; no default): A note for the reader of the file.
- `$extensions` (group; no default): Data of other programs, kept as it is.
- `$extensions.io.operad.desktop` (group; no default): What the operad desktop app reads of the theme besides its tokens.
- `$extensions.io.operad.desktop.name` (text; no default; not empty): The theme's name for a person.
- `$extensions.io.operad.desktop.extends` (text; no default; `light`, `dark`, `paper`, `paper-dark`): The built-in theme whose tokens this one starts from.
- `color` (group; no default): The 33 semantic colors. A standalone theme may leave out menu (its color is then its lift color).
- `<group>.$type` (text; no default): The kind of the token, as the Design Tokens format names it. It may be left out. If given, it is `color` in color and surface, `fontFamily` in font, `dimension` in size, radius and space, `number` in opacity and `shadow` in shadow.
- `<group>.$description` (text; no default): A note for the reader of the file.
- `<group>.$extensions` (group; no default): Data of other programs, kept as it is.
- `color.ground` (`<color>`; no default): The window: sidebar and lists sit directly on it. Hosts ink, mid, weak and now text.
- `<token>.$value` (as the token; required): The value of the token.
- `<token>.$type` (text; no default): The kind of the token, as the Design Tokens format names it. It may be left out. If given, it is `color` in color and surface, `fontFamily` in font, `dimension` in size, radius and space, `number` in opacity and `shadow` in shadow.
- `<token>.$description` (text; no default): A note for the reader of the file.
- `<token>.$extensions` (group; no default): Data of other programs, kept as it is.
- `color.sheet` (`<color>`; no default): The one open thing (the paper), the selected list row, menus and dialogs. Hosts ink, mid, weak, now, err, ok and warn text.
- `color.fill` (`<color>`; no default): Inputs, secondary buttons, code blocks, the person's own messages, id chips. Hosts ink, mid, weak, err and ok text.
- `color.hov` (`<color>`; no default): Hover on ground, the current page in the sidebar, the quiet send button. Hosts ink, mid and weak text.
- `color.edge` (`<color>`; no default): The 1px edge of the sheet and the row lines of a table. About 1.2:1: a divider only, never the only outline of a control.
- `color.faint` (`<color>`; no default): The steps a task has not reached, and the track of a usage bar. Not a text color.
- `color.ink` (`<color>`; no default): Titles and body text. Reads on ground, sheet, fill, hov, tint and errbg.
- `color.mid` (`<color>`; no default): Secondary sentences and quiet button labels. Reads on ground, sheet, fill, hov and tint.
- `color.weak` (`<color>`; no default): Times, ids, labels, placeholders. Reads on ground, sheet, fill and hov.
- `color.pri` (`<color>`; no default): Fill of the one primary button in a view. Near-black in light, near-white in dark, russet in both paper themes. Pair with onpri.
- `color.onpri` (`<color>`; no default): Text and icons on pri.
- `color.now` (`<color>`; no default): What is selected or focused: the chosen option, the focus ring, links, code keywords. Reads on ground, sheet, fill and tint.
- `color.past` (`<color>`; no default): Finished steps. A bar color, 3:1 or better on the surfaces their bars stand on, not a text color. In both paper themes it is ink.
- `color.step` (`<color>`; no default): The step a task is on now. A bar color, 3:1 or better on ground and sheet, not a text color. In both paper themes it is ochre, because the russet now is too close to err.
- `color.tint` (`<color>`; no default): Fill of the chosen option and of a notice that something was done. Hosts ink, mid and now text.
- `color.err` (`<color>`; no default): A failed step, a failure in words, the destructive fill. Reads on ground, sheet and fill; pair a fill with onerr.
- `color.onerr` (`<color>`; no default): Text on an err fill.
- `color.errbg` (`<color>`; no default): An invalid field and the confirmation of a risky action. Hosts ink text.
- `color.warn` (`<color>`; no default): Usage that is nearly spent. Reads as text on ground and sheet.
- `color.ok` (`<color>`; no default): Connected, a passed check mark, strings in code. Reads as text on sheet and fill.
- `color.lift` (`<color>`; no default): A raised surface, one opaque ground for controls and cards: a secondary button, a choice, the selected row or pill, a card of details, the message field, the question card. A control has lift-shadow, a card has card-shadow. Hosts ink, mid, weak, err and ok text.
- `color.well` (`<color>`; no default): A well that holds raised things: a group of task rows, the filter, a chain's link pills, the answer field, the send button while the field is empty. Hosts ink, mid and weak text.
- `color.menu` (`<color>`; no default): The ground of menus, popovers and dialogs, always with pop. Hosts ink, mid, weak, err and ok text.
- `color.scrim` (`<color>`; no default): Behind a dialog.
- `color.addbg` (`<color>`; no default): Background of added diff lines. ink reads on it.
- `color.delbg` (`<color>`; no default): Background of removed diff lines. ink reads on it.
- `color.syn-k` (`<color>`; no default): Syntax: keywords, on fill.
- `color.syn-s` (`<color>`; no default): Syntax: strings, on fill.
- `color.syn-c` (`<color>`; no default): Syntax: comments, on fill.
- `color.syn-n` (`<color>`; no default): Syntax: everything else, on fill.
- `color.tl-close` (`<color>`; no default): macOS window control (close) in window mocks only; not an app color.
- `color.tl-min` (`<color>`; no default): macOS window control (minimize) in window mocks only; not an app color.
- `color.tl-max` (`<color>`; no default): macOS window control (zoom) in window mocks only; not an app color.
- `font` (group; no default): Font families.
- `font.sans` (`<font family>`; no default): The interface: sidebar, lists, tables, buttons.
- `font.read` (`<font family>`; no default): Titles, questions and chat text.
- `font.mono` (`<font family>`; no default): Ids, commands, code and the terminal.
- `size` (group; no default): Sizes of type and layout.
- `size.title` (`<size>`; no default): The title of the open thing. One per view.
- `size.question` (`<size>`; no default): A question a task asks the person. Line height 1.45.
- `size.reading` (`<size>`; no default): Messages in a chat.
- `size.reading-line` (`<size>`; no default): The line height of reading.
- `size.control` (`<size>`; no default): Buttons, icon buttons and sidebar items.
- `size.control-sm` (`<size>`; no default): Buttons inside a table row.
- `size.control-input` (`<size>`; no default): Form fields.
- `size.toolbar` (`<size>`; no default): The header inside the sheet.
- `size.sidebar` (`<size>`; no default): Sidebar width.
- `size.sidebar-icon` (`<size>`; no default): Sidebar width in a narrow window.
- `size.list-column` (`<size>`; no default): List column width.
- `size.chat-column` (`<size>`; no default): Text width when the sheet has no list beside it.
- `size.table-row` (`<size>`; no default): Row height in the Tasks table.
- `size.step-w` (`<size>`; no default): Width of one step bar.
- `size.step-h` (`<size>`; no default): Height of one step bar.
- `radius` (group; no default): Corner radii.
- `radius.2` (`<size>`; no default): Step bars and usage bars.
- `radius.6` (`<size>`; no default): Id chips.
- `radius.8` (`<size>`; no default): Buttons, sidebar items, menu items.
- `radius.10` (`<size>`; no default): List rows, options, form fields.
- `radius.12` (`<size>`; no default): Menus, notices, code blocks.
- `radius.14` (`<size>`; no default): Kept for older theme files; the app draws 12, 16 and 20.
- `radius.16` (`<size>`; no default): Blocks: a well, a card, a notice, a popover, the person's messages.
- `radius.20` (`<size>`; no default): The sheet, the message field, the question card.
- `radius.pill` (`<size>`; no default): Buttons, the filter and its pills, the answer field.
- `space` (group; no default): Spacing.
- `space.2` (`<size>`; no default): Between rows in a list and between options.
- `space.4` (`<size>`; no default): Between buttons in a header.
- `space.6` (`<size>`; no default): Between quiet controls.
- `space.8` (`<size>`; no default): The sheet's distance from the window edge; between a label and its field.
- `space.10` (`<size>`; no default): Between paragraphs of one message; icon to label in the sidebar.
- `space.14` (`<size>`; no default): Inside a list row, left and right.
- `space.16` (`<size>`; no default): Inside fields, options and code blocks, left and right.
- `space.26` (`<size>`; no default): Between the blocks of a chat: message, question, details.
- `space.32` (`<size>`; no default): From the sheet's edge to its text column, at least.
- `surface` (group; no default): The raised look's surfaces.
- `surface.lift` (`<color>`; no default): A raised surface, one opaque ground for controls and cards: a secondary button, a choice, the selected row or pill, a card of details, the message field, the question card. A control has lift-shadow, a card has card-shadow. Hosts ink, mid, weak, err and ok text.
- `surface.well` (`<color>`; no default): A well that holds raised things: a group of task rows, the filter, a chain's link pills, the answer field, the send button while the field is empty. Hosts ink, mid and weak text.
- `surface.menu` (`<color>`; no default): The ground of menus, popovers and dialogs, always with pop. Hosts ink, mid, weak, err and ok text. A standalone theme may leave it out: it is then the lift surface.
- `shadow` (group; no default): The raised look's shadows.
- `shadow.lift` (`<shadow>`; no default): The shadow of a control: a button, a choice, an icon button, the chosen part of a segmented control and the selected row. In the dark themes it is a hairline ring and nothing else.
- `shadow.pri` (`<shadow>`; no default): The highlight and shadow of the primary button and the send button.
- `shadow.soft` (`<shadow>`; no default): The shadow of the message field and the question card, and nowhere else.
- `shadow.pop` (`<shadow>`; no default): Menus, popovers and dialogs only.
- `shadow.card` (`<shadow>`; no default): The shadow of a card and of a raised block that holds other things. A standalone theme may leave it out: it is then the lift shadow.
- `opacity` (group; no default): Opacities.
- `opacity.disabled` (`<number>`; no default): Disabled buttons. Say near the button why it is off.
- `<color>` (text): `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa` in hexadecimal digits; `oklch(0.62 0.12 250)`, with an opacity as `oklch(62% 0.12 250 / 0.5)`; or another token of the same group, such as `{color.now}`.
- `<font family>` (text or list of text): The name of a font, such as `"Inter"`; a list of names in the order they are tried, such as `["Inter", "sans-serif"]`; or another token of the same group, such as `{font.sans}`.
- `<size>` (group or text): 0 or more pixels: `{ "value": 12, "unit": "px" }`, the text `12px`, or another token of the same group, such as `{size.control}`.
- `<size>.value` (number; required; 0 or more): The number of the size.
- `<size>.unit` (text; required; `px`): The unit of the size: always px.
- `<number>` (number or text): A number from 0 to 1. The format also takes another token of the same group, but opacity has no other one.
- `<shadow>` (text): One or more layers with commas between them, as CSS box-shadow has them: `inset` for an inner one, then x, y, blur and spread in pixels (the last two may be left out) and a color as `#rrggbb` (or its other hexadecimal forms), `rgb()` or `rgba()`, such as `0 1px 2px rgba(0,0,0,.2)`; or another token of the same group, such as `{shadow.lift}`.

<!-- /settings -->
