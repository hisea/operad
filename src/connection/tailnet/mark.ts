/**
 * Marks a request that the tailnet node's proxy passed on to serve. The mark
 * is a fresh secret for this running process, never a value a caller can set:
 * the proxy replaces any value of the header, and serve accepts only the
 * secret it generated.
 */

import { randomBytes, timingSafeEqual } from "node:crypto";

/** The internal header the loopback proxy uses to mark forwarded requests. */
export const TAILNET_MARK_HEADER = "x-operad-tailnet-request";

const MARK = randomBytes(32).toString("hex");

/** Whether a request came through the tailnet node's proxy. */
export function isTailnetRequest(request: Request): boolean {
  const given = request.headers.get(TAILNET_MARK_HEADER);
  if (given === null) return false;
  const expected = Buffer.from(MARK);
  const actual = Buffer.from(given);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export { MARK as TAILNET_MARK_VALUE };
