import { describe, expect, test } from "bun:test";
import { normalizeAddress, pairInputOf, readPairing, tokensOf, withoutTokens } from "../../src/logic/pairing";

describe("what a person gives to pair", () => {
  test("the pairing link of operad pair gives the address and the token", () => {
    expect(readPairing({ link: "operad://pair?url=http%3A%2F%2F192.168.1.2%3A8766%2F&token=operad_abc" })).toEqual({
      url: "http://192.168.1.2:8766",
      token: "operad_abc",
    });
  });

  test("an address and a token work without a link", () => {
    expect(readPairing({ address: " studio.local:8766/ ", token: " operad_abc " })).toEqual({
      url: "http://studio.local:8766",
      token: "operad_abc",
    });
  });

  test("what is not a pairing says why", () => {
    expect(() => readPairing({ link: "https://example.com" })).toThrow("operad://pair?");
    expect(() => readPairing({ link: "operad://pair?url=http%3A%2F%2Fa" })).toThrow("no address or token");
    expect(() => readPairing({ address: "http://a" })).toThrow("needs a token");
    expect(() => normalizeAddress("ftp://a")).toThrow("not an http address");
  });
});

describe("what the one Pair button sends", () => {
  const fields = (link: string, address: string, token: string) => ({ link, address, token });
  test("with text in the link field it sends the link, whatever else is filled", () => {
    expect(pairInputOf(fields("operad://pair?url=x&token=t", "10.0.0.5", "other"))).toEqual({ link: "operad://pair?url=x&token=t" });
    expect(pairInputOf(fields("operad://pair?url=x&token=t", "", ""))).toEqual({ link: "operad://pair?url=x&token=t" });
    expect(pairInputOf(fields("not a link", "10.0.0.5", "other"))).toEqual({ link: "not a link" });
  });

  test("with the link field empty it sends the address and the token, when both have text", () => {
    expect(pairInputOf(fields("", "10.0.0.5:8766", "good"))).toEqual({ address: "10.0.0.5:8766", token: "good" });
    expect(pairInputOf(fields("   ", "10.0.0.5:8766", "good"))).toEqual({ address: "10.0.0.5:8766", token: "good" });
  });

  test("with neither a link nor both an address and a token it sends nothing: the button cannot be pressed", () => {
    expect(pairInputOf(fields("", "", ""))).toBeUndefined();
    expect(pairInputOf(fields("", "10.0.0.5", ""))).toBeUndefined();
    expect(pairInputOf(fields("", "", "good"))).toBeUndefined();
    expect(pairInputOf(fields("", "  ", "good"))).toBeUndefined();
  });
});

describe("a token never stays in a line shown", () => {
  test("the tokens of an input are the token field's and the link's own", () => {
    expect(tokensOf({ address: "a", token: " s3cret " })).toEqual(["s3cret"]);
    expect(tokensOf({ link: "operad://pair?url=http%3A%2F%2Fa&token=l1nk" })).toEqual(["l1nk"]);
    expect(tokensOf({ link: "nonsense" })).toEqual([]);
  });

  test("a message loses every token in it", () => {
    expect(withoutTokens("refused s3cret and s3cret", ["s3cret"])).toBe("refused … and …");
    expect(withoutTokens("nothing here", ["s3cret"])).toBe("nothing here");
  });
});
