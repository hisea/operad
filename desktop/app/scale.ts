// The interface scale in percent, as a signal of its own: the pages read it without the files the choice is kept in.
import { signal } from "nsh";
import type { Scale } from "../src/logic/fonts";

export const scale = signal<Scale>(100);

/** The interface scale in percent. */
export const interfaceScale = (): Scale => scale();
