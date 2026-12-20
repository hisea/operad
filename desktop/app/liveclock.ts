// One clock for the running times a page shows: it ticks at the next moment
// what is shown can change, only while `active` says a shown time is running,
// and through one signal so a tick redraws only the text that reads it. No
// timer is made when nothing runs, and the effect's cleanup clears it when
// the page is gone.
import { effect, signal, untracked } from "nsh";

export function liveClock(active: () => boolean, next: (now: number) => number | undefined): () => number {
  const now = signal(Date.now());
  effect(() => {
    if (!active()) return undefined;
    const at = Date.now();
    const delay = next(at);
    if (delay === undefined) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (ms: number): void => {
      timer = setTimeout(() => {
        timer = undefined;
        if (stopped) return;
        const current = Date.now();
        now.set(current);
        const nextDelay = next(current);
        if (!stopped && nextDelay !== undefined) arm(Math.max(1, Math.ceil(nextDelay)));
      }, Math.max(1, Math.ceil(ms)));
    };
    // A value read before the effect began is refreshed once, as a page saw it before its time was running.
    arm(untracked(() => now()) === at ? delay : 1);
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
  });
  return () => now();
}
