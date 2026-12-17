import type { PairInput } from "../shared/host";

/** A server's address and the token it gave this app. */
export interface Pairing {
  readonly url: string;
  readonly token: string;
}

/** The address as the origin and path the server answers on, without a trailing slash. */
export function normalizeAddress(address: string): string {
  const given = address.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `http://${given}`);
  } catch {
    throw new Error(`"${given}" is not an address`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`"${given}" is not an http address`);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * What a person gave to pair: the pairing link `operad pair` shows
 * (`operad://pair?url=…&token=…`), or an address and a token.
 */
export function readPairing(input: PairInput): Pairing {
  const link = input.link?.trim() ?? "";
  if (link !== "") {
    if (!link.startsWith("operad://pair?")) throw new Error("a pairing link starts with operad://pair?");
    const query = new URLSearchParams(link.slice("operad://pair?".length));
    const url = query.get("url");
    const token = query.get("token");
    if (url === null || token === null || token.trim() === "") throw new Error("the pairing link has no address or token");
    return { url: normalizeAddress(url), token: token.trim() };
  }
  const token = input.token?.trim() ?? "";
  if (token === "") throw new Error("pairing needs a token");
  return { url: normalizeAddress(input.address ?? ""), token };
}
