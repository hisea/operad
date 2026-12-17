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
  readonly lastUsedAt?: number;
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
      const { hash, projects, createdAt, lastUsedAt } = object.data;
      if (typeof hash !== "string" || !Array.isArray(projects) || typeof createdAt !== "number") {
        continue;
      }
      grants.push({
        session: object.id,
        hash,
        createdAt,
        projects: projects.filter((item): item is string => typeof item === "string"),
        ...(typeof lastUsedAt === "number" ? { lastUsedAt } : {}),
      });
    }
    if (page.next === undefined) return grants;
    cursor = page.next;
  }
}

function publicGrant(grant: StoredGrant): SessionGrant {
  return {
    session: grant.session,
    projects: grant.projects,
    createdAt: grant.createdAt,
    ...(grant.lastUsedAt === undefined ? {} : { lastUsedAt: grant.lastUsedAt }),
  };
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

/** Records that a session's token was used, unless it is gone or already recorded at this time. */
export function markSessionTokenUsed(store: Store, session: string, clock: () => number = Date.now): void {
  const object = store.get(TOKEN_OBJECT_TYPE, session);
  if (object === undefined) return;
  const { hash, projects, createdAt, lastUsedAt } = object.data;
  if (typeof hash !== "string" || !Array.isArray(projects) || typeof createdAt !== "number") return;
  const now = clock();
  if (lastUsedAt === now) return;
  store.put(
    TOKEN_OBJECT_TYPE,
    session,
    { hash, projects: projects.filter((item): item is string => typeof item === "string"), createdAt, lastUsedAt: now },
    "connection:token-used",
  );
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

/**
 * The client tokens: one per app (the desktop, a phone), for the fixed HTTP
 * resources. They are kept beside the session tokens in the same store, as
 * their own kind: a client token is refused on MCP, a session token on the
 * resources.
 */
export const CLIENT_TOKEN_OBJECT_TYPE = "client-token";

/** What a client token names: the app it was made for. */
export interface ClientGrant {
  readonly client: string;
  readonly createdAt: number;
  readonly lastUsedAt?: number;
}

function storedClients(store: Store): (ClientGrant & { readonly hash: string })[] {
  const grants: (ClientGrant & { readonly hash: string })[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(CLIENT_TOKEN_OBJECT_TYPE, {
      ...(cursor === undefined ? {} : { cursor }),
      limit: 1000,
    });
    for (const object of page.objects) {
      const { hash, createdAt, lastUsedAt } = object.data;
      if (typeof hash !== "string" || typeof createdAt !== "number") continue;
      grants.push({
        client: object.id,
        hash,
        createdAt,
        ...(typeof lastUsedAt === "number" ? { lastUsedAt } : {}),
      });
    }
    if (page.next === undefined) return grants;
    cursor = page.next;
  }
}

function publicClient(grant: ClientGrant): ClientGrant {
  return {
    client: grant.client,
    createdAt: grant.createdAt,
    ...(grant.lastUsedAt === undefined ? {} : { lastUsedAt: grant.lastUsedAt }),
  };
}

/** Makes a client's token. A client has one: an earlier token stops working. */
export function createClientToken(
  store: Store,
  input: { readonly client: string },
  clock: () => number = Date.now,
): { readonly token: string; readonly grant: ClientGrant } {
  if (input.client.trim().length === 0) throw new Error("a client token needs a name");
  const token = `operad_${randomBytes(32).toString("base64url")}`;
  const grant = { client: input.client, createdAt: clock() };
  store.put(
    CLIENT_TOKEN_OBJECT_TYPE,
    grant.client,
    { hash: hashOf(token), createdAt: grant.createdAt },
    "connection:client-token-created",
  );
  return { token, grant };
}

/** The clients that have a token. */
export function listClientTokens(store: Store): readonly ClientGrant[] {
  return storedClients(store).map(publicClient);
}

/** Records that a client's token was used, unless it is gone or already recorded at this time. */
export function markClientTokenUsed(store: Store, client: string, clock: () => number = Date.now): void {
  const object = store.get(CLIENT_TOKEN_OBJECT_TYPE, client);
  if (object === undefined) return;
  const { hash, createdAt, lastUsedAt } = object.data;
  if (typeof hash !== "string" || typeof createdAt !== "number") return;
  const now = clock();
  if (lastUsedAt === now) return;
  store.put(
    CLIENT_TOKEN_OBJECT_TYPE,
    client,
    { hash, createdAt, lastUsedAt: now },
    "connection:client-token-used",
  );
}

/** Changes a client token's name; the token keeps working. */
export function renameClientToken(store: Store, client: string, name: string): ClientGrant | undefined {
  const target = name.trim();
  if (target.length === 0) throw new Error("a client token needs a name");
  const existing = store.get(CLIENT_TOKEN_OBJECT_TYPE, client);
  if (existing === undefined) return undefined;
  const { hash, createdAt, lastUsedAt } = existing.data;
  if (typeof hash !== "string" || typeof createdAt !== "number") return undefined;
  const old: ClientGrant = {
    client,
    createdAt,
    ...(typeof lastUsedAt === "number" ? { lastUsedAt } : {}),
  };
  if (client === target) return old;
  if (store.get(CLIENT_TOKEN_OBJECT_TYPE, target) !== undefined) {
    throw new Error(`a token named "${target}" already exists`);
  }
  const data = { ...existing.data, createdAt };
  // Put the new name first: a live stream of the old name still finds its token if it sees the removal.
  store.put(CLIENT_TOKEN_OBJECT_TYPE, target, data, "connection:client-token-renamed");
  store.remove(CLIENT_TOKEN_OBJECT_TYPE, client, "connection:client-token-renamed");
  return { ...old, client: target };
}

export function revokeClientToken(store: Store, client: string): void {
  if (store.get(CLIENT_TOKEN_OBJECT_TYPE, client) === undefined) return;
  store.remove(CLIENT_TOKEN_OBJECT_TYPE, client, "connection:client-token-revoked");
}

/** The client a token names now, or undefined for an unknown or revoked one. */
export function verifyClientToken(store: Store, token: string): ClientGrant | undefined {
  const given = Buffer.from(hashOf(token), "hex");
  let found: ClientGrant | undefined;
  for (const grant of storedClients(store)) {
    const stored = Buffer.from(grant.hash, "hex");
    if (stored.length === given.length && timingSafeEqual(stored, given)) {
      found = publicClient(grant);
    }
  }
  return found;
}
