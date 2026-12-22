// The skills of a bot's chat as the list "/" shows them (desktop and phone). They are read each time the list is
// asked for, so a skill added or removed shows without a restart. A server that cannot say (an older one) has none.
import { computed, effect, signal, untracked } from "nsh";
import type { ChatSkill, OperadClient } from "../src/api/operad-api";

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
