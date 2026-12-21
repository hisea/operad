/**
 * Shell lines that wait in a test. Each ends by itself when the folder it
 * belongs to is gone or the process that started it is gone, so a killed test
 * run or a failed cleanup leaves no shell looping.
 */

import { dirname } from "node:path";

function holds(folder: string, starter: number): string {
  return `[ -d '${folder}' ] && kill -0 ${starter} 2>/dev/null`;
}

/** Waits for `file`. A fixture process passes its own starter, the test that may outlive it. */
export function waitLine(file: string, starter: number = process.pid): string {
  return `while [ ! -f '${file}' ] && ${holds(dirname(file), starter)}; do sleep 0.01; done`;
}

/** Stays running until it is stopped: for a command a test stops itself. */
export function holdLine(folder: string, starter: number = process.pid): string {
  return `while ${holds(folder, starter)}; do sleep 0.05; done`;
}
