import { needsHttps, type PlainHttpRule } from "./address";
import type { PairInput } from "./host";
import { WORDS } from "./words";

/** A server's address and the token it gave this app. */
export interface Pairing {
  readonly url: string;
  readonly token: string;
}

/**
 * The address as the origin and path the server answers on, without a trailing slash.
 * Refused when it would send the token unencrypted beyond this network (`needsHttps`).
 */
export function normalizeAddress(address: string, rule: PlainHttpRule = {}): string {
  const given = address.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `http://${given}`);
  } catch {
    throw new Error(`"${given}" is not an address`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`"${given}" is not an http address`);
  if (needsHttps(url.href, rule)) throw new Error(WORDS.plainHttp);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * What a person gave to pair: the pairing link `operad pair` shows
 * (`operad://pair?url=…&token=…`), or an address and a token.
 */
export function readPairing(input: PairInput, rule: PlainHttpRule = {}): Pairing {
  const link = input.link?.trim() ?? "";
  if (link !== "") {
    if (!link.startsWith("operad://pair?")) throw new Error("a pairing link starts with operad://pair?");
    const query = new URLSearchParams(link.slice("operad://pair?".length));
    const url = query.get("url");
    const token = query.get("token");
    if (url === null || token === null || token.trim() === "") throw new Error("the pairing link has no address or token");
    return { url: normalizeAddress(url, rule), token: token.trim() };
  }
  const token = input.token?.trim() ?? "";
  if (token === "") throw new Error("pairing needs a token");
  return { url: normalizeAddress(input.address ?? "", rule), token };
}

/** What the Pair page's three fields hold. */
export interface PairFields {
  readonly link: string;
  readonly address: string;
  readonly token: string;
}

/**
 * What the one Pair button sends: with text in the pairing link field, the link, whatever
 * else is filled; with that field empty, the address and the token when both have text;
 * otherwise nothing, and the button cannot be pressed.
 */
export function pairInputOf(fields: PairFields): PairInput | undefined {
  if (fields.link.trim() !== "") return { link: fields.link };
  if (fields.address.trim() !== "" && fields.token.trim() !== "") return { address: fields.address, token: fields.token };
  return undefined;
}

/** The tokens an input holds: the token field's, and the link's own. */
export function tokensOf(input: PairInput): readonly string[] {
  const found: string[] = [];
  const token = input.token?.trim() ?? "";
  if (token !== "") found.push(token);
  const link = input.link?.trim() ?? "";
  if (link.startsWith("operad://pair?")) {
    const inLink = new URLSearchParams(link.slice("operad://pair?".length)).get("token")?.trim() ?? "";
    if (inLink !== "") found.push(inLink);
  }
  return found;
}

/** A message with every one of the tokens left out of it: an error line never carries a token. */
export function withoutTokens(message: string, tokens: readonly string[]): string {
  return tokens.reduce((line, token) => line.split(token).join("…"), message);
}
