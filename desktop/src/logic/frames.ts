// Things that arrive together are handled together: at most one update per frame.

/** Asks for `run` at the next frame; the function it returns takes the request back. */
export type Schedule = (run: () => void) => () => void;

export interface PerFrame<T> {
  /** Keeps `item` for the next frame; asks for a frame only if none is asked for already. */
  readonly push: (item: T) => void;
  /** Handles what is kept now, without waiting for the frame. */
  readonly flush: () => void;
  /** Drops what is kept and takes back the frame asked for. */
  readonly stop: () => void;
}

/**
 * Collects what is pushed and hands it to `apply` once per frame, in order, in one call: the last item
 * of a burst is in the call of its frame, never dropped. While nothing is pushed nothing is scheduled.
 */
export function perFrame<T>(apply: (items: readonly T[]) => void, schedule: Schedule): PerFrame<T> {
  let kept: T[] = [];
  let cancel: (() => void) | undefined;
  const flush = (): void => {
    cancel = undefined;
    if (kept.length === 0) return;
    const items = kept;
    kept = [];
    apply(items);
  };
  return {
    push: (item) => {
      kept.push(item);
      if (cancel === undefined) cancel = schedule(flush);
    },
    flush: () => {
      cancel?.();
      flush();
    },
    stop: () => {
      cancel?.();
      cancel = undefined;
      kept = [];
    },
  };
}
