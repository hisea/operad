// The pixel pictures of bots: the switch as desktop.json holds it, which character a bot is, and the files the app ships.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { characterOf } from "../../src/logic/botavatar";
import { botAvatarOf, withBotAvatar } from "../../src/logic/settings";
import { WORD_TABLES } from "../../src/logic/words";

const DESKTOP = resolve(import.meta.dir, "../..");

describe("the Bot Avatar setting", () => {
  test.each([
    ["no file", undefined, false],
    ["not JSON", "not json", false],
    ["no key", "{}", false],
    ["a word", '{"botAvatar":"true"}', false],
    ["a number", '{"botAvatar":1}', false],
    ["null", '{"botAvatar":null}', false],
    ["false", '{"botAvatar":false}', false],
    ["true", '{"botAvatar":true}', true],
  ] as const)("%s reads as %p", (_name, text, on) => {
    expect(botAvatarOf(text)).toBe(on);
  });

  test("writing it keeps every other key", () => {
    expect(JSON.parse(withBotAvatar('{"scale":110,"other":1}', true))).toEqual({ scale: 110, other: 1, botAvatar: true });
    expect(botAvatarOf(withBotAvatar('{"botAvatar":true}', false))).toBe(false);
  });

  test("its words are those approved, and are in ADR 0002 D2", () => {
    expect(WORD_TABLES.en.botAvatar).toBe("Bot Avatar");
    expect(WORD_TABLES["zh-Hans"].botAvatar).toBe("Bot 头像");
    expect(readFileSync(join(DESKTOP, "..", "docs", "adr", "0002-core-boundary.md"), "utf8")).toContain("| Bot Avatar | Bot 头像 |");
  });
});

describe("which character a bot is", () => {
  const ids = ["b1", "b2", "assistant", "research", "tech-lead", "ada", "写作助手", ""];

  test("the same id has the same character: these are written down, so a change of the hash shows", () => {
    expect(ids.map((id) => characterOf(id, 3))).toEqual([0, 0, 0, 1, 2, 1, 0, 1]);
    // The published FNV-1a value of "a" is 0xe40c292c.
    expect(characterOf("a", 2 ** 31)).toBe(0xe40c292c % 2 ** 31);
  });

  test("it is a whole number inside the range, for any count", () => {
    for (const count of [1, 2, 3, 7]) {
      for (const id of ids) {
        const at = characterOf(id, count);
        expect(Number.isInteger(at) && at >= 0 && at < count).toBe(true);
      }
    }
  });

  test("it does not depend on the order of the list", () => {
    const forward = new Map(ids.map((id) => [id, characterOf(id, 3)]));
    for (const id of [...ids].reverse()) expect(characterOf(id, 3)).toBe(forward.get(id) ?? -1);
  });

  test("bots are spread over all three characters", () => {
    expect(new Set(Array.from({ length: 30 }, (_, at) => characterOf(`bot-${at}`, 3))).size).toBe(3);
  });
});

test("the pictures the app ships are the design's, byte for byte", () => {
  for (const n of [1, 2, 3]) {
    for (const part of ["head", "bust"]) {
      const name = `bot-${n}-${part}.png`;
      expect(readFileSync(join(DESKTOP, "app", "bots", name)).equals(readFileSync(join(DESKTOP, "design", "pixel", name)))).toBe(true);
    }
  }
});
