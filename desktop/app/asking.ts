// Whether a dialog that waits for an answer is open: the list of commands does not open over one.
import { signal, untracked } from "nsh";

const open = signal(0);

/** Notes such a dialog; the function returned says it is answered. */
export function holdAsking(): () => void {
  untracked(() => open.update((count) => count + 1));
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    untracked(() => open.update((count) => count - 1));
  };
}

export function isAsking(): boolean {
  return untracked(() => open()) > 0;
}
