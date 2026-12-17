import { describe, expect, test } from "bun:test";
import { normalizeAddress, readPairing } from "../../src/logic/pairing";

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
