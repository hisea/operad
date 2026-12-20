// One clock for the running times a page shows: it ticks at the next moment
// what is shown can change, only while `active` says a shown time is running,
// and through one signal so a tick redraws only the text that reads it. No
// timer is made when nothing runs, and the effect's cleanup clears it when
// the page is gone. Reading it always gives the present time, so a new drawing
// is right even while nothing ticks.
import { effect, signal } from "nsh";

export function liveClock(active: () => boolean, next: (now: number) => number | undefined): () => number {
  const ticked = signal(0);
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
        ticked.update((count) => count + 1);
        const current = Date.now();
        const nextDelay = next(current);
        if (!stopped && nextDelay !== undefined) arm(Math.max(1, Math.ceil(nextDelay)));
      }, Math.max(1, Math.ceil(ms)));
    };
    arm(delay);
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
  });
  return () => {
    ticked();
    return Date.now();
  };
}
