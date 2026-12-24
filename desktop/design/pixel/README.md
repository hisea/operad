# Pixel rooms and pixel bot pictures

A first set of game-style pixel art for the apps (owner, 2026-12-24). Two things use it, each behind its own switch in
Settings. Both switches are off at first, and with a switch off everything is as it is today.

- "Pixel rooms", in Chinese 像素房间: a room for each project.
- "Bot Avatar", in Chinese Bot 头像: a pixel picture for each bot.

The four words are approved (owner, 2026-12-24; the second switch's words and both Chinese words came through the lead).

Boards: `desktop/design/boards/PixelGameRooms*`, `PixelGameProject*`, `PixelGameApp*`. The boards hold copies of these
pictures inside them. The phone has none of this in the first version; `ios/design/boards/PhonePixelGame*` is kept for
later.

## Where the pictures come from

Made on 2026-12-24 with Google's image model Nano Banana 3 (`gemini-nano-banana-3`), 19 generations, then cut down to
native pixels by a script. The first character was made by restyling the starter picture
`starters/cozy_48/jp_urban_nb3_card.png` of the skill `nb3-pixel-character-craft`, and the idle pose from its pose card
`mannequins/cozy_48/topdown4/cards/ref2_idle_S_2x4.png`. Every other picture was made from that first character and
words. No picture copies a character of a game.

The skill's `LICENSE` file is a dual licence. Its first part reads "ART ASSETS & MANNEQUINS (mannequins/, samples/) —
CC0 1.0 Universal". Its `README.md` reads "All Style Starters, Mannequins, `ref2` Pose Cards, Action Skeletons, and
Showcase Samples (`starters/`, `mannequins/`, `samples/`): CC0 1.0 Universal (Public Domain)", and
`starters/STARTER_CATALOG.json` reads `"license": "CC0-1.0 Clean-Room Original"`. The `LICENSE` heading itself does not
name `starters/`; the other two files do.

## Files

Every picture is a PNG with transparency and no metadata, 126 KB in all. Draw them at a whole multiple of their size
with no smoothing. An animated strip is one row of 64 by 64 cells; the figure stands on the bottom row of its cell, in
the middle.

| File | Size | Frames | What |
| --- | --- | --- | --- |
| `room.png` | 320 x 180 | 1 | the empty room |
| `agent-claude.png`, `agent-codex.png`, `agent-pi.png` | 256 x 64 | 4 | that agent typing at a desk |
| `agent-other.png` | 256 x 64 | 4 | any other agent (grok, agy and later ones) typing at a desk |
| `desk-machine.png` | 256 x 64 | 4 | a desk with nobody, a progress bar on its screen |
| `pile-1.png`, `pile-2.png`, `pile-3.png` | 28 x 18, 29 x 27, 29 x 37 | 1 | the queue, three heights |
| `folder-waits.png` | 28 x 22 | 1 | a task that waits for the person |
| `folder-failed.png` | 34 x 25 | 1 | a pending task whose last step failed |
| `bell-rings.png` | 21 x 19 | 1 | the counter's bell, ringing |
| `bot-1-head.png`, `bot-2-head.png`, `bot-3-head.png` | 20 x 18 | 1 | a bot in the sidebar |
| `bot-1-bust.png`, `bot-2-bust.png`, `bot-3-bust.png` | 24 x 26 | 1 | a bot in a chat's title and in the phone's list |

Temporary: the three piles, the two folders and the bell came out at a finer grid than the characters and are too
large beside them. They will be made again. Their file names, sizes and places stay as they are here, so what is built
on them does not change.

## The room

One room is one project. A task is a thing, an agent is a person.

- A person sits at a desk only while an agent runs. Which strip says the agent. One turn of the four frames takes
  0.8 s for a person and 1.6 s for the machine desk. With less motion asked by the system, the first frame stands still.
- A step that only runs commands (checks, a merge) is the machine desk, with nobody.
- The agent that reviews sits at the whiteboard.
- The queue is a pile by the door: `pile-1` for 1 to 2 tasks, `pile-2` for 3 to 6, `pile-3` for more; above 12 a
  second and third pile stand beside it as on the board.
- A task that waits for acceptance, or whose agent asks, is `folder-waits` on the counter with `bell-rings`.
- A pending task whose last step failed is `folder-failed` on the floor before the counter.
- Four desks at most. With more agents running, four sit, and the line below the room says the number.
- The project's name is real text on a drawn sign above the door: left 19, top 12, height 15, at most 72 wide, cut
  with an ellipsis. Fill `#EBD3A2`, edge and text `#3E2A2E`, one pixel of `#F6E6C2` inside the top and of `#C9A66E`
  inside the bottom. These colours belong to the picture and do not follow the theme.
- Below the room one line in the words of the task list: Queued, Working, Pending, each with its number; a project
  with no task says "No task yet".
- A person opens the task it works on. A pile, the counter or the sign opens the project and its tasks.

Places in native pixels, x the middle of the thing and y its lower edge:

| Thing | x, y |
| --- | --- |
| first pile | 40, 116 (more piles: 58, 124 and 26, 132) |
| desks for writing | 92, 134; 128, 152; 92, 168; 166, 170 |
| machine desk | 150, 126 |
| desk of the reviewer | 206, 136 |
| folder on the counter | 252, 96 (a second: 258, 99) |
| bell | 268, 80 |
| folder on the floor | 262, 136 |

Things lower on the floor are drawn over things higher up.

The room is drawn at 2 times, 640 by 360 pt: on a page Projects as a grid of rooms, and at the top of a project's
page above its tasks. A press on the word Projects in the sidebar opens the page Projects; the arrow beside it still
folds the group (owner, 2026-12-24). The board's note that says this is not decided is older.

## Bot pictures

Each bot has one character. Three exist. The sidebar shows the head at 20 by 18 pt, a chat's title and the phone's
list show the upper body at 24 by 26 pt, both at 1 time. A bot's character is worked out from the bot's id, so it
stays the same whatever the order of the list; from the fourth bot on, characters repeat (lead, 2026-12-24; the owner
knows).

## Not drawn yet

Tasks done today (the trophies are part of `room.png`), an agent that asks while it sits, a room of its own for each
project, rooms on the phone, the dark themes beyond one render.
