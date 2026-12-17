/**
 * The links an app understands. A pairing link carries the address and the
 * token of a server, so a phone can scan it.
 */

/** The scheme of every link. */
export const LINK_SCHEME = "operad://";

/** The link a QR code carries: `operad://pair?url=<url>&token=<token>`. */
export function pairLink(url: string, token: string): string {
  return `${LINK_SCHEME}pair?url=${encodeURIComponent(url)}&token=${encodeURIComponent(token)}`;
}
