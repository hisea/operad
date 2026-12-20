import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fingerprintOf, makeKeyPair } from "../../src/connection/node-crypto.ts";
import {
  createJoinCode,
  dropExpiredJoinCodes,
  JOIN_CODE_OBJECT_TYPE,
  JOIN_CODE_TTL_MS,
  JoinRefusal,
  listNodeKeys,
  loadServerKey,
  removeNodeKey,
  SERVER_KEY_FILE,
  useJoinCode,
} from "../../src/connection/node-keys.ts";
import { openStore, type Store } from "../../src/store/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

async function store(): Promise<Store> {
  return openStore({ path: join(await tempRoot(), "store.sqlite") });
}

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof JoinRefusal) return error.message;
    throw error;
  }
  throw new Error("not refused");
}

describe("join codes", () => {
  test("a code registers one node's public key once; only the public key is stored", async () => {
    const s = await store();
    const { code, expiresAt } = createJoinCode(s, "linux", 1_000);
    expect(code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    expect(expiresAt).toBe(1_000 + JOIN_CODE_TTL_MS);
    const pair = makeKeyPair();
    const joined = useJoinCode(s, code.toLowerCase(), pair.publicKey, 2_000);
    expect(joined).toEqual({ node: "linux", publicKey: pair.publicKey, fingerprint: fingerprintOf(pair.publicKey), joinedAt: 2_000 });
    expect(listNodeKeys(s).map((key) => key.node)).toEqual(["linux"]);
    // Neither the code nor anything private is in the store.
    const facts = JSON.stringify(s.readSync());
    expect(facts).not.toContain(code);
    expect(facts).not.toContain("PRIVATE KEY");
    expect(refusal(() => useJoinCode(s, code, makeKeyPair().publicKey, 2_001))).toBe("the join code is not known or was used already");
    s.close();
  });

  test("a code expires on the injected clock, and an expired one is used up too", async () => {
    const s = await store();
    const { code } = createJoinCode(s, "linux", 1_000);
    const pair = makeKeyPair();
    expect(refusal(() => useJoinCode(s, code, pair.publicKey, 1_000 + JOIN_CODE_TTL_MS + 1))).toContain("has expired");
    expect(refusal(() => useJoinCode(s, code, pair.publicKey, 1_000))).toBe("the join code is not known or was used already");
    expect(listNodeKeys(s)).toEqual([]);
    s.close();
  });

  test("expired codes are taken away", async () => {
    const s = await store();
    createJoinCode(s, "linux", 1_000);
    createJoinCode(s, "mac", 5_000);
    dropExpiredJoinCodes(s, 1_000 + JOIN_CODE_TTL_MS + 1);
    expect(s.list(JOIN_CODE_OBJECT_TYPE).objects.map((object) => object.data.node)).toEqual(["mac"]);
    s.close();
  });

  test("a name that joined cannot get a code or join again until it is removed", async () => {
    const s = await store();
    const first = createJoinCode(s, "linux", 1_000);
    const second = createJoinCode(s, "linux", 1_000);
    useJoinCode(s, first.code, makeKeyPair().publicKey, 1_001);
    expect(refusal(() => createJoinCode(s, "linux", 1_002))).toContain("remove it in the app's Settings first");
    expect(refusal(() => useJoinCode(s, second.code, makeKeyPair().publicKey, 1_002))).toContain("has joined");
    expect(removeNodeKey(s, "linux")?.node).toBe("linux");
    expect(createJoinCode(s, "linux", 1_003).code).toMatch(/-/);
    s.close();
  });

  test("a name a queue could not name, or a key that is not Ed25519, is refused", async () => {
    const s = await store();
    expect(refusal(() => createJoinCode(s, "a b", 1_000))).toContain("is not a worker node's name");
    expect(refusal(() => createJoinCode(s, "../x", 1_000))).toContain("is not a worker node's name");
    const { code } = createJoinCode(s, "linux", 1_000);
    expect(refusal(() => useJoinCode(s, code, "not a key", 1_000))).toContain("not an Ed25519 key");
    s.close();
  });
});

describe("the server's key", () => {
  test("is made once in the home, of mode 600, and read again after", async () => {
    const home = await tempRoot();
    const made = loadServerKey(home);
    const path = join(home, SERVER_KEY_FILE);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8")).toContain("PRIVATE KEY");
    const again = loadServerKey(home);
    expect(again.publicKey).toBe(made.publicKey);
    expect(again.fingerprint).toBe(fingerprintOf(made.publicKey));
  });
});
