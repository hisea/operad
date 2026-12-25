// The Pixel rooms switch kept in desktop.json: read when the app opens, and written when the person turns it.
import { ChoiceStore } from "../src/logic/choicestore";
import { pixelRooms } from "./pixelroom";
import { readPixelRooms, writePixelRooms } from "./ports";

const store = new ChoiceStore<boolean>(false, readPixelRooms, writePixelRooms, (on) => pixelRooms.set(on));

// Reads the choice from desktop.json.
export async function loadPixelRooms(): Promise<void> {
  await store.load();
}

// The person turns the switch: the rooms come or go at once, and desktop.json keeps it.
export function choosePixelRooms(on: boolean): void {
  store.change(() => on);
}
