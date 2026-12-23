// The ask button of a project's page: the bot's own chat is given "About <project>: " in its message field, with the
// cursor after it. Nothing is sent. The phone does the same with its own field (../../ios/app/askbot.ts).
import { batch, untracked } from "nsh";
import { withAbout } from "../src/logic/projecttasks";
import { WORDS } from "../src/logic/words";
import { heldOf } from "./botfiles";

export function putAbout(chat: string, project: string): void {
  const held = heldOf(chat);
  const about = WORDS.aboutProject(project);
  batch(() => {
    held.text.set(withAbout(untracked(held.text), about));
    held.caret.set(about.length);
  });
}
