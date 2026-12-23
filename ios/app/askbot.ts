// The ask button of a project's page: the bot's own chat is given "About <project>: " in its message field, with the
// cursor after it. Nothing is sent.
import { batch, untracked } from "nsh";
import { withAbout } from "../../desktop/src/logic/projecttasks";
import { WORDS } from "../../desktop/src/logic/words";
import { heldOf } from "./files";

export function putAbout(chat: string, project: string): void {
  const held = heldOf(chat);
  const about = WORDS.aboutProject(project);
  batch(() => {
    held.text.set(withAbout(untracked(held.text), about));
    held.caret.set(about.length);
  });
}
