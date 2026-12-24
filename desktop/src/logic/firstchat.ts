// A bot's empty Main chat (boards FirstBotChat, PhoneFirstChat): when its three rows show, what each says and what a
// press puts in the message field. One table for both apps; app/firstchat.tsx and ../../../ios/app/firstchat.tsx draw it.
import { withAbout } from "./projecttasks";
import { WORDS } from "./words";

export interface FirstRow {
  readonly id: "make" | "project" | "schedule";
  readonly icon: "spark" | "stack" | "clock";
  readonly title: () => string;
  readonly line: () => string;
  /** The start of a message: the field gets it, with the cursor after it. */
  readonly start: () => string;
}

export const FIRST_ROWS: readonly FirstRow[] = [
  { id: "make", icon: "spark", title: () => WORDS.firstMake, line: () => WORDS.firstMakeLine, start: () => WORDS.firstMakeStart },
  { id: "project", icon: "stack", title: () => WORDS.firstProject, line: () => WORDS.firstProjectLine, start: () => WORDS.firstProjectStart },
  { id: "schedule", icon: "clock", title: () => WORDS.firstSchedule, line: () => WORDS.firstScheduleLine, start: () => WORDS.firstScheduleStart },
];

/** The rows stand in a bot's Main chat while nothing is in it. A topic's chat is `bot-<bot>.<rest>`. */
export function showsFirstRows(chat: { readonly bot: boolean; readonly id: string }, nothingSaid: boolean): boolean {
  return chat.bot && !chat.id.includes(".") && nothingSaid;
}

/**
 * The field's text after a row is pressed. A field that holds only the start another row put there becomes this row's
 * start; what the person wrote stays, after it.
 */
export function draftWithStart(draft: string, start: string): string {
  return FIRST_ROWS.some((row) => row.start() === draft) ? start : withAbout(draft, start);
}
