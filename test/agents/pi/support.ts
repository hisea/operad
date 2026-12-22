/** Shared by the tests that run pi's own library against a fake model. */

/**
 * Runs `register` on pi's model runtime and waits for the model refreshes it
 * starts: they write into the agent folder. Every refresh, later ones too, is
 * added to `refreshes`, for a test to wait for before it removes that folder.
 */
export async function registerSettled(
  runtime: object,
  register: () => void,
  refreshes: Promise<unknown>[] = [],
): Promise<void> {
  const refresh = Reflect.get(runtime, "refresh") as (...args: unknown[]) => unknown;
  Reflect.set(runtime, "refresh", (...args: unknown[]) => {
    const running = refresh.apply(runtime, args);
    refreshes.push(Promise.resolve(running).catch(() => undefined));
    return running;
  });
  register();
  await settled(refreshes);
}

/** Waits for every refresh in the list, ones added while waiting too. */
export async function settled(refreshes: readonly Promise<unknown>[]): Promise<void> {
  for (let at = 0; at < refreshes.length; at += 1) await refreshes[at];
}
