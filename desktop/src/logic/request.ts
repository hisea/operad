import { needsHttps, type PlainHttpRule } from "./address";
import { WORDS } from "./words";

/**
 * Where a request of the window goes: `path` on the server's origin, and only
 * under `/v1/`. A path that could name another host or leave `/v1/` (`//`,
 * `@` or a backslash before the query) is refused, so the token never goes
 * anywhere else.
 */
export function serverAddress(base: string, path: string): string | undefined {
  const beforeQuery = path.split("?")[0] ?? "";
  if (!beforeQuery.startsWith("/v1/") || beforeQuery.includes("//") || beforeQuery.includes("@") || beforeQuery.includes("\\")) {
    return undefined;
  }
  let url: URL;
  let origin: string;
  try {
    url = new URL(path, base);
    origin = new URL(base).origin;
  } catch {
    return undefined;
  }
  if (url.origin !== origin || !url.pathname.startsWith("/v1/")) return undefined;
  return url.href;
}

/** The fetch the generated client takes. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The line a refused request gives, as the shell gave it before. */
export const REFUSED_LINE = "the app refused a request outside the server's /v1/";

/**
 * The fetch the Native Shell app gives the generated client for the server at
 * `base`: it sends a request only to that server's origin under `/v1/`
 * (`serverAddress`), and never follows a redirect, so the token in the
 * request's headers reaches no other origin or path. A redirect is refused
 * with the same line as a request outside `/v1/`. Nothing is sent to an
 * address that needs https (`needsHttps` under `rule`).
 */
export function serverFetch(base: string, fetchImpl: Fetch, rule: PlainHttpRule = {}): Fetch {
  return async (url, init) => {
    let origin: string;
    try {
      origin = new URL(base).origin;
    } catch {
      throw new Error(REFUSED_LINE);
    }
    const address = url.startsWith(`${origin}/`) ? serverAddress(origin, url.slice(origin.length)) : undefined;
    if (address === undefined) throw new Error(REFUSED_LINE);
    if (needsHttps(address, rule)) throw new Error(WORDS.plainHttp);
    const response = await fetchImpl(address, { ...init, redirect: "manual" });
    if (String(response.type) === "opaqueredirect" || (response.status >= 300 && response.status < 400) || response.redirected) {
      await response.body?.cancel();
      throw new Error(REFUSED_LINE);
    }
    return response;
  };
}
