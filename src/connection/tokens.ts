/**
 * The MCP tokens (ADR 0002 D11): one per agent session, made by the server,
 * limited to named projects and revocable. Only a token's hash is stored, so
 * the token is shown once, to whoever made it, and never again.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Store } from "../store/index.ts";

export const TOKEN_OBJECT_TYPE = "mcp-token";

/** What a token may do: act as one session in the named projects. */
export interface SessionGrant {
  readonly session: string;
  readonly projects: readonly string[];
  readonly createdAt: number;
}

interface StoredGrant extends SessionGrant {
  readonly hash: string;
}

function hashOf(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function storedGrants(store: Store): StoredGrant[] {
  const grants: StoredGrant[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(TOKEN_OBJECT_TYPE, {
      ...(cursor === undefined ? {} : { cursor }),
      limit: 1000,
    });
    for (const object of page.objects) {
      const { hash, projects, createdAt } = object.data;
      if (typeof hash !== "string" || !Array.isArray(projects) || typeof createdAt !== "number") {
        continue;
      }
      grants.push({
        session: object.id,
        hash,
        createdAt,
        projects: projects.filter((item): item is string => typeof item === "string"),
      });
    }
    if (page.next === undefined) return grants;
    cursor = page.next;
  }
}

function publicGrant(grant: StoredGrant): SessionGrant {
  return { session: grant.session, projects: grant.projects, createdAt: grant.createdAt };
}

/** Makes a session's token. A session has one: an earlier token stops working. */
export function createSessionToken(
  store: Store,
  input: { readonly session: string; readonly projects: readonly string[] },
  clock: () => number = Date.now,
): { readonly token: string; readonly grant: SessionGrant } {
  if (input.session.trim().length === 0) throw new Error("a token needs a session id");
  if (input.projects.length === 0 || input.projects.some((id) => id.trim().length === 0)) {
    throw new Error("a token needs at least one project");
  }
  const token = `operad_${randomBytes(32).toString("base64url")}`;
  const grant = { session: input.session, projects: [...input.projects], createdAt: clock() };
  store.put(
    TOKEN_OBJECT_TYPE,
    grant.session,
    { hash: hashOf(token), projects: grant.projects, createdAt: grant.createdAt },
    "connection:token-created",
  );
  return { token, grant };
}

/** The sessions that have a token. */
export function listSessionTokens(store: Store): readonly SessionGrant[] {
  return storedGrants(store).map(publicGrant);
}

export function revokeSessionToken(store: Store, session: string): void {
  if (store.get(TOKEN_OBJECT_TYPE, session) === undefined) return;
  store.remove(TOKEN_OBJECT_TYPE, session, "connection:token-revoked");
}

/** The grant a token gives now, or undefined for an unknown or revoked one. */
export function verifySessionToken(store: Store, token: string): SessionGrant | undefined {
  const given = Buffer.from(hashOf(token), "hex");
  let found: SessionGrant | undefined;
  for (const grant of storedGrants(store)) {
    const stored = Buffer.from(grant.hash, "hex");
    if (stored.length === given.length && timingSafeEqual(stored, given)) found = publicGrant(grant);
  }
  return found;
}
