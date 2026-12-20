/**
 * A server that refuses the token (HTTP 401) while the app is paired with it:
 * the phone then forgets the pairing and returns to Pair. The fetch the
 * client uses is wrapped so that every request, whichever page makes it, ends
 * in one place.
 */
import type { Fetch } from "./request";

/** What the server said when it refused: its `message`, or none. */
export async function refusalMessage(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.clone().json()) as { readonly message?: unknown };
    return typeof body.message === "string" && body.message !== "" ? body.message : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `inner`, telling `onRefused` of each response with status 401 (the url asked
 * and what the server said) before it is returned unchanged, so the caller
 * still sees the 401.
 */
export function unauthorizedFetch(inner: Fetch, onRefused: (url: string, message: string | undefined) => void): Fetch {
  return async (url, init) => {
    const response = await inner(url, init);
    if (response.status === 401) onRefused(url, await refusalMessage(response));
    return response;
  };
}
