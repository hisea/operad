// The form of the first run's bot (../src/logic/botform.ts, as the New bot page uses it). The app holds it, not the
// card: the server's change stream can tell of the new bot before Create is answered, and the page with the card is gone
// then, while the answer still opens the bot's chat.
import { signal } from "nsh";
import type { Bot } from "../src/api/operad-api";
import { NewBotForm, type NewBotClient } from "../src/logic/botform";
import { firstBotAgent, type AgentRow } from "../src/logic/setup";
import { WORDS } from "../src/logic/words";

export interface FirstBot {
  readonly form: NewBotForm;
  /** Changes with each change of the form. */
  readonly tick: () => number;
}

let held: { readonly client: NewBotClient; readonly name: string; readonly bot: FirstBot } | undefined;

/**
 * The first bot's form for this server: its name "Assistant" in the app's language, its agent the one given. The same
 * form is given again until the server or the language changes, or the bot is made.
 */
export function firstBot(client: NewBotClient, agent: string, created: (bot: Bot) => void): FirstBot {
  const name = WORDS.assistant;
  if (held?.client === client && held.name === name) return held.bot;
  dropFirstBot();
  const tick = signal(0);
  const form = new NewBotForm(
    client,
    () => tick.update((count) => count + 1),
    (bot) => {
      dropFirstBot();
      created(bot);
    },
    { name, agent, fields: ["name", "agent"] },
  );
  held = { client, name, bot: { form, tick } };
  void form.load();
  return held.bot;
}

/** The agents were read again: a form that is held moves with them, also while no card shows it. */
export function followFirstBot(rows: readonly AgentRow[]): void {
  held?.bot.form.follow((chosen) => firstBotAgent(rows, chosen));
}

/** The server is another, or the bot is made: no answer under way is taken. */
export function dropFirstBot(): void {
  held?.bot.form.dispose();
  held = undefined;
}
