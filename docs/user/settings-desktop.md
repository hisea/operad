# Desktop app settings

Answers: every setting of `desktop.json`, where the file is, and what in the desktop app changes each.

## desktop.json

The app writes this file when something changes in **Settings** or a part of the window is moved. After an edit by hand it counts at the next start of the app; a value that is not allowed counts as the default. It is in the folder `operad-desktop`:

- macOS: `~/Library/Application Support/operad-desktop/`
- Windows: `%APPDATA%\operad-desktop\`
- Linux: `~/.config/operad-desktop/`

What changes each setting:

- **Language**: `language`
- **Theme**: `theme` and `transparency`. **Import a theme…** adds a [theme file](settings-theme.md).
- **Bot Avatar**, on the Theme page: `botAvatar`. Off unless you turn it on. On, each bot has a small pixel picture: its head beside its name in the sidebar and its upper body beside the title of its chat. A bot keeps the same picture; there are three, so bots share them. A change shows at once.
- **Pixel rooms**, on the Theme page: `pixelRooms`. Off unless you turn it on. On, a project's page has a button that opens a drawn room of what goes on in it, and the word Projects in the sidebar opens the rooms of all projects: see [Projects](projects.md). A change shows at once.
- **App icon**, only on a Mac: `appIcon`. Light, Dark, Paper or Paper dark; Dark unless another is chosen. The icon in the Dock changes at once. While the app is closed, the Dock shows the dark one it was packaged with. The iPhone app has [its own choice](iphone.md).
- **Fonts**: `fonts` and, under **Interface scale**, `scale`
- **Notifications**: `notifications`. See [Notifications](notifications.md).
- **Editor**, only on a Mac: `editor`
- Dragging the edge of a list: `listWidth`
- Hiding the sidebar, or closing its groups: `sidebarClosed` and `sidebarGroups`
- **Pair** and **This computer**, on the page of the server at the foot of the sidebar: `address`
- The question at the first start: `askedService`
- **Skip** on **Get started**, or a first bot or project: `setupDone`

The Tailnet node and the worker nodes are on the **Settings** page too, but belong to the server: see [Server settings](settings-server.md).

The token is not in this file. It is in the system's keychain.

<!-- settings: desktop/desktop.schema.json -->

- `$schema` (text; no default): The address of this file's JSON Schema, for an editor. It changes nothing in operad.
- `address` (text; no default): The paired server's address; without it, this computer's server.
- `askedService` (true or false; no default): The app asked once whether to keep the server running on this computer.
- `setupDone` (list of text; no default): The servers whose Get started page has ended: it was skipped, or the server had a bot or a project. This computer's server is local, another one its address.
- `sidebarClosed` (true or false; default `false`): Whether the sidebar is closed to the 72px icon rail.
- `sidebarGroups` (group; no default): Whether the sidebar's Bots and Projects groups are open. Both are open at first; a missing or unknown value is open. Other keys are kept as they are.
- `sidebarGroups.bots` (true or false; default `true`): Whether the Bots group is open.
- `sidebarGroups.projects` (true or false; default `true`): Whether the Projects group is open.
- `language` (text; default `system`; `system`, `en`, `zh-Hans`): The language of the app: the system's (Simplified Chinese gives zh-Hans, anything else English), English, or Simplified Chinese. A missing or unknown value is system.
- `listWidth` (whole number; default `316`; 260 to 420): The width in points of the list beside the sheet (the Inbox, a project's or a bot's tasks), one for every page with a list. A value out of range is brought into it; a missing or broken one is 316.
- `fonts` (group; no default): The person's fonts for the three parts of the app. A part left out follows the theme's fonts. A field that is missing, broken or unknown is left out; a size out of its range is brought into it. Where the system lacks a family, the theme's font is used.
- `fonts.interface` (group; no default): Lists, buttons and menus.
- `fonts.interface.family` (text; no default; 1 to 80 characters): The name of a font family on this computer.
- `fonts.interface.size` (whole number; no default; 12 to 16): In points; 13 when not given.
- `fonts.reading` (group; no default): Titles, questions and chat text. The size is the chat text's; titles and questions grow with it.
- `fonts.reading.family` (text; no default; 1 to 80 characters): The name of a font family on this computer.
- `fonts.reading.size` (whole number; no default; 13 to 20): In points; the theme's reading size when not given.
- `fonts.reading.weight` (number; no default; `300`, `400`, `500`, `600`): Light, Regular, Medium or Semibold; only a weight the family has is used.
- `fonts.code` (group; no default): Code, commands and the terminal.
- `fonts.code.family` (text; no default; 1 to 80 characters): The name of a font family on this computer.
- `fonts.code.size` (whole number; no default; 12 to 16): In points; 13 when not given.
- `fonts.code.weight` (number; no default; `300`, `400`, `500`, `600`): Light, Regular, Medium or Semibold; only a weight the family has is used.
- `editor` (group; no default): The app a task's folder opens in (Settings, Editor). Without it, or when no app of this Mac has this identifier any more, none is chosen.
- `editor.id` (text; required; letters, digits, `.`, `_` and `-`, not starting with `-`): The app's bundle identifier.
- `editor.name` (text; no default): The app's name, as it is shown.
- `notifications` (true or false; default `false`): Whether the app shows a macOS notification when something waits in the inbox, and the count on its Dock icon. A missing or unknown value is false.
- `botAvatar` (true or false; default `false`): Whether a bot has a pixel picture: its head in the sidebar, its upper body in the title of its chat. A missing or unknown value is false.
- `pixelRooms` (true or false; default `false`): Whether a project's page has a button that opens its pixel room, and the word Projects in the sidebar opens the rooms of all projects. A missing or unknown value is false.
- `transparency` (whole number; default `50`; 0 to 100): How much of what is behind the window shows through the sidebar, from 0 (the ground opaque) to 100 (glass). 50 is the look before the setting. A missing or unknown value is 50.
- `appIcon` (text; default `dark`; `light`, `dark`, `paper`, `paper-dark`): The look of the app's icon in the Dock and the app switcher while the app runs, on macOS. The app's own icon, shown while it does not run, is dark. A missing or unknown value is dark.
- `scale` (number; default `100`; `90`, `100`, `110`, `125`): The interface scale in percent: text, and the sizes of controls, steps, rows, radii and spaces. The title bar, the sidebar, the toolbar and the columns keep their size. A missing or unknown value is 100.
- `theme` (group; no default): The theme for each appearance of the system: a built-in theme (light, dark, paper, paper-dark) or the id of a `<id>.tokens` file in the themes folder beside this file. A missing or refused theme falls back to the built-in light or dark.
- `theme.light` (text; default `light`; small letters, digits and `-`): The theme while the system is light.
- `theme.dark` (text; default `dark`; small letters, digits and `-`): The theme while the system is dark.

<!-- /settings -->
