// The skills of a bot's chat: for the list "/" (desktop and phone) and for the skills menu with the tool servers
// (desktop). They are read each time the list or the menu is asked for, so a skill added or removed shows without a
// restart. A server that cannot say (an older one) has none.
import { cleanup, computed, effect, signal, untracked } from "nsh";
import type { ChatSkill, ChatTools, OperadClient } from "../src/api/operad-api";
import { agentTakesTools, namesTools } from "../src/logic/skillsmenu";
import { cardsOf, type CardName } from "../src/logic/commandcard";

/**
 * The commands with a card that the server has the reads for. Asked as the field is made, so that they are known when a
 * person types one, and again at "/" (a server that was away is asked anew; ../src/logic/commandcard.ts keeps a sure answer).
 */
export function cardsFor(client: OperadClient, asking: () => boolean): () => readonly CardName[] {
  const cards = signal<readonly CardName[]>([]);
  const read = (): void => void cardsOf(client).then((found) => cards.set(found));
  untracked(read);
  const open = computed(asking);
  effect(() => {
    if (open()) untracked(read);
  });
  return () => cards();
}

export function skillsFor(client: OperadClient, chat: string, asking: () => boolean): () => readonly ChatSkill[] {
  const skills = signal<readonly ChatSkill[]>([]);
  // Memoized, so typing on in the list asks nothing more.
  const open = computed(asking);
  effect(() => {
    if (!open()) return undefined;
    const stop = new AbortController();
    untracked(() => client.readChatTools(chat, stop.signal)).then(
      (tools) => {
        if (!stop.signal.aborted) skills.set(tools.skills);
      },
      () => {
        if (!stop.signal.aborted) skills.set([]);
      },
    );
    return () => stop.abort();
  });
  return skills;
}

// What each chat's field last read for its menu: the foot of a chat is made again as the chat goes on, and the button
// must not go and come each time.
const held = new WeakMap<OperadClient, Map<string, ChatTools>>();

export interface ToolsMenuData {
  /** What the menu lists; undefined while the field offers no menu: the server cannot say, or the agent takes neither. */
  readonly tools: () => ChatTools | undefined;
  /** Asks again; what was read stays until the answer. */
  readonly read: () => void;
}

/** The lists of a chat's skills menu, read once as the field is made and again at each `read`. */
export function toolsFor(client: OperadClient, chat: string, agent: string | undefined): ToolsMenuData {
  const chats = held.get(client) ?? new Map<string, ChatTools>();
  held.set(client, chats);
  const tools = signal<ChatTools | undefined>(chats.get(chat));
  let asked: AbortController | undefined;
  cleanup(() => asked?.abort());
  const read = (): void => {
    asked?.abort();
    const stop = new AbortController();
    asked = stop;
    const answered = async (): Promise<void> => {
      const found = await client.readChatTools(chat, stop.signal);
      const offered = namesTools(found) || agentTakesTools((await client.readBotOptions(stop.signal)).agents, agent);
      if (stop.signal.aborted) return;
      if (offered) chats.set(chat, found);
      else chats.delete(chat);
      tools.set(offered ? found : undefined);
    };
    // A read that fails keeps what is shown; a server that never answered offers no menu.
    void answered().catch(() => undefined);
  };
  untracked(read);
  return { tools, read };
}
