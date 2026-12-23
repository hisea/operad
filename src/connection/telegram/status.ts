/** What `operad doctor` reports of the Telegram connection, without the token. */

import { messageOf } from "../../platform/support.ts";
import { readTelegramSettings, readTelegramToken } from "./settings.ts";
import { readBotName, readLastError } from "./state.ts";

export interface TelegramStatus {
  readonly ok: boolean;
  readonly on: boolean;
  readonly connected: boolean;
  /** True when Telegram says the token is not one of its bots'. */
  readonly refused?: boolean;
  readonly detail: string;
}

/** Reads whether a token is set and whether the bot was last reached, never the token itself. */
export async function telegramStatus(home: string): Promise<TelegramStatus> {
  const settings = await readTelegramSettings(home);
  if (!settings.ok) return { ok: false, on: false, connected: false, detail: settings.message };
  let token;
  try {
    token = await readTelegramToken(home);
  } catch (error) {
    const line = messageOf(error).split(/\r?\n/, 1)[0] ?? "";
    return {
      ok: false,
      on: false,
      connected: false,
      detail: `the Telegram token cannot be read: ${line}`,
    };
  }
  if (token === undefined) {
    return { ok: true, on: false, connected: false, detail: "off; no token is set" };
  }
  // A token Telegram refuses is said also after the bot's name is known: the name is kept from the last time it worked,
  // the line of the last error is cleared by every read that works.
  const error = readLastError(home);
  const refused = error?.includes("Unauthorized") === true;
  const username = readBotName(home);
  if (username !== undefined && !refused) {
    return { ok: true, on: true, connected: true, detail: `on, connected as @${username}` };
  }
  return {
    ok: false,
    on: true,
    connected: false,
    ...(refused ? { refused: true } : {}),
    detail: error === undefined ? "on, not connected" : `on, not connected: ${error}`,
  };
}
