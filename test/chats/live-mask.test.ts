/**
 * The secret values in live output: whatever the pieces a reply comes in, what
 * is sent is what masking the whole reply at once gives, and no part of a value.
 */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { afterAll } from "bun:test";
import { FakeAdapter } from "../../src/agents/fake.ts";
import { maskStoredText } from "../../src/chats/items.ts";
import { LiveMask } from "../../src/chats/live-mask.ts";
import { SecretMask } from "../../src/chats/secret-mask.ts";
import { openChats, openStore } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const whole = (text: string, secrets: readonly string[]): string => maskStoredText(text, secrets, {});

// Values that begin another, stand in another, overlap another, repeat themselves, or are written differently in JSON.
const SECRETS = ["abcdef", "abcdefghij", "cdefgh", "ghijkl", "zzzzzz", 'pa"ss\\word', "line one\nline two"];

const TEXTS = [
  "say abcdef and abcdefghij now",
  "abcdefghijkl",
  "abcde is not one, abcdefgh is, abcdefabcdef too",
  "zzzzzzzzz then zzzzz",
  `it is pa"ss\\word or ${JSON.stringify('pa"ss\\word')} end`,
  `line one\nline two and ${JSON.stringify("line one\nline two")} and line one`,
  "ghijklabcdefghijzzzzzz",
  "ends with the start of one: abcd",
];

/** What the live mask sends for these pieces. */
function sent(pieces: readonly string[], secrets: readonly string[]): string {
  const mask = new LiveMask();
  return pieces.map((piece) => mask.push(piece, secrets)).join("");
}

/** What may be sent of a text: what it masks to, less an end that could begin a value. */
function check(text: string, pieces: readonly string[], secrets: readonly string[] = SECRETS): void {
  const out = sent(pieces, secrets);
  const full = whole(text, secrets);
  expect(full.startsWith(out)).toBe(true);
  // An end that begins no value is closed by a character none has, and then everything is sent.
  const mask = new LiveMask();
  const closed = pieces.map((piece) => mask.push(piece, secrets)).join("") + mask.push("|", secrets);
  expect(closed).toBe(whole(`${text}|`, secrets));
  for (const secret of secrets) expect(out).not.toContain(secret);
}

describe("a reply cut into pieces", () => {
  test("cut in two and in three at every place, it sends what masking the whole gives", () => {
    for (const text of TEXTS) {
      for (let first = 0; first <= text.length; first += 1) {
        check(text, [text.slice(0, first), text.slice(first)]);
        for (let second = first; second <= text.length; second += 1) {
          check(text, [text.slice(0, first), text.slice(first, second), text.slice(second)]);
        }
      }
    }
  });

  test("a character at a time, after each one nothing of a value that may still come is sent", () => {
    for (const text of TEXTS) {
      const mask = new LiveMask();
      let out = "";
      for (let at = 0; at < text.length; at += 1) {
        out += mask.push(text.charAt(at), SECRETS);
        // Whatever follows, what was sent stays the start of what the whole masks to.
        for (const rest of ["", ...SECRETS.flatMap((secret) => [secret, secret.slice(3)])]) {
          expect(whole(text.slice(0, at + 1) + rest, SECRETS).startsWith(out)).toBe(true);
        }
      }
    }
  });

  test("overlapping values go as one place, with no rest of either", () => {
    expect(whole("x abcdefghi y", ["abcdef", "defghi"])).toBe("x *** y");
    expect(sent(["x abcde", "fg", "hi y."], ["abcdef", "defghi"])).toBe("x *** y.");
  });

  test("a value added while the reply runs is not sent, also when it began in what was sent", () => {
    const mask = new LiveMask();
    const first = mask.push("the key is sk-li", []);
    const later = ["sk-live-0123456789"];
    const rest = mask.push("ve-0123456789 done", later);
    expect(first + rest).toBe("the key is sk-li*** done");
    // Held back when it came: nothing of it goes out.
    const early = new LiveMask();
    expect(early.push("a sk-li", ["sk-live-0123456789"])).toBe("a ");
    expect(early.push("ve-0123456789.", ["sk-live-0123456789"])).toBe("***.");
  });

  test("only the new piece and a short end are looked at, however long the reply", () => {
    const looked = (pieces: number): number => {
      let longest = 0;
      const mask = new LiveMask();
      for (let at = 0; at < pieces; at += 1) {
        mask.push("words and abcd ".repeat(10), SECRETS);
        const held: unknown = Reflect.get(mask, "text");
        longest = Math.max(longest, typeof held === "string" ? held.length : Infinity);
      }
      return longest;
    };
    expect(looked(4_000)).toBe(looked(400 * 1));
  });
});

describe("the live output of a chat", () => {
  test("a value that becomes secret after it was sent is told again masked, and a new watcher never gets it", async () => {
    const store = openStore({ path: join(await tempRoot(), "store.sqlite") });
    const adapter = new FakeAdapter();
    const mask = new SecretMask();
    const chats = openChats({ store, adapters: [adapter], mask });
    const chat = chats.open({ agent: "fake", folder: "/tmp" });
    let shown = "";
    let arrived = (): void => undefined;
    const next = (): Promise<void> => new Promise((resolve) => (arrived = resolve));
    chats.watchOutput(chat.id, (output) => {
      shown = shown.slice(0, output.from) + output.text;
      arrived();
    });
    let told = next();
    const done = chats.sendMessage(chat.id, { text: "go" });
    while (adapter.lastSession === undefined) await new Promise((resolve) => setImmediate(resolve));
    const session = adapter.lastSession;
    session.text("token-12345678 ");
    await told;
    expect(shown).toBe("token-12345678 ");
    mask.begin("another", ["token-12345678"]);
    told = next();
    session.text("and on");
    await told;
    expect(shown).toBe("*** and on");
    let late = "";
    chats.watchOutput(chat.id, (output) => (late = output.text))();
    expect(late).toBe("*** and on");
    session.end();
    await done;
    store.close();
  });
});
