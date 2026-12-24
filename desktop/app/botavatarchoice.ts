// The Bot Avatar switch kept in desktop.json: read when the app opens, and written when the person turns it.
import { ChoiceStore } from "../src/logic/choicestore";
import { botAvatar } from "./botavatar";
import { readBotAvatar, writeBotAvatar } from "./ports";

const store = new ChoiceStore<boolean>(false, readBotAvatar, writeBotAvatar, (on) => botAvatar.set(on));

// Reads the choice from desktop.json.
export async function loadBotAvatar(): Promise<void> {
  await store.load();
}

// The person turns the switch: the pictures come or go at once, and desktop.json keeps it.
export function chooseBotAvatar(on: boolean): void {
  store.change(() => on);
}
