import { afterEach, describe, expect, test } from "bun:test";
import { pairLink } from "../../../src/connection/link";
import { readScannedLink, refusalLine, type PairLinkRefusal } from "../../src/logic/pairlink";
import { setWordsLanguage, WORD_TABLES } from "../../src/logic/words";

const TOKEN = "secret-token-1234";

describe("a scanned pairing link", () => {
  afterEach(() => setWordsLanguage("en"));

  test("the link the server makes is read back into its address and token", () => {
    const link = pairLink("http://192.168.1.20:8766", TOKEN);
    expect(readScannedLink(link)).toEqual({ ok: true, input: { address: "http://192.168.1.20:8766", token: TOKEN } });
    expect(readScannedLink(`  ${link}\n`)).toEqual({ ok: true, input: { address: "http://192.168.1.20:8766", token: TOKEN } });
    expect(readScannedLink(pairLink("https://mac.example.ts.net", "a b+c/d"))).toEqual({ ok: true, input: { address: "https://mac.example.ts.net", token: "a b+c/d" } });
  });

  test("anything else is refused, each for its own reason", () => {
    const refusal = (text: string): PairLinkRefusal | "ok" => {
      const read = readScannedLink(text);
      return read.ok ? "ok" : read.refusal;
    };
    expect(refusal("")).toBe("notLink");
    expect(refusal("hello world")).toBe("notLink");
    expect(refusal("hello")).toBe("notOperad");
    expect(refusal("https://example.com/?token=x")).toBe("notOperad");
    expect(refusal("WIFI:S:home;P:pass;;")).toBe("notOperad");
    expect(refusal("operad://settings?url=http%3A%2F%2Fa&token=t")).toBe("notPairing");
    expect(refusal("operad://pair/extra?url=http%3A%2F%2Fa&token=t")).toBe("notPairing");
    expect(refusal("operad://pair")).toBe("noAddress");
    expect(refusal("operad://pair?token=t")).toBe("noAddress");
    expect(refusal("operad://pair?url=&token=t")).toBe("noAddress");
    expect(refusal("operad://pair?url=ftp%3A%2F%2Fa&token=t")).toBe("badAddress");
    expect(refusal("operad://pair?url=a.example&token=t")).toBe("badAddress");
    expect(refusal("operad://pair?url=http%3A%2F%2F&token=t")).toBe("badAddress");
    expect(refusal("operad://pair?url=http%3A%2F%2Fuser%3Apw%40host&token=t")).toBe("badAddress");
    expect(refusal("operad://pair?url=http%3A%2F%2F%25&token=t")).toBe("badAddress");
    expect(refusal("operad://pair?url=http%3A%2F%2Fhost%3Abadport&token=t")).toBe("badAddress");
    expect(refusal("operad://pair?url=http%3A%2F%2Fhost%3A99999&token=t")).toBe("badAddress");
    expect(refusal("operad://pair?url=http%3A%2F%2Fa&token=t")).toBe("ok");
    expect(refusal("operad://pair?url=http%3A%2F%2Fa")).toBe("noToken");
    expect(refusal("operad://pair?url=http%3A%2F%2Fa&token=")).toBe("noToken");
    expect(refusal("operad://pair?url=http%3A%2F%2Fa&token=%20")).toBe("noToken");
  });

  test("a refusal's line is a word of the table, in the language in use, and never holds the scanned text", () => {
    const refusals: PairLinkRefusal[] = ["notLink", "notOperad", "notPairing", "noAddress", "badAddress", "plainHttp", "noToken"];
    const read = readScannedLink(`operad://pair?url=ftp%3A%2F%2Fa&token=${TOKEN}`);
    expect(read.ok).toBe(false);
    for (const language of ["en", "zh-Hans"] as const) {
      setWordsLanguage(language);
      const lines = refusals.map(refusalLine);
      expect(new Set(lines).size).toBe(refusals.length);
      for (const line of lines) {
        expect(Object.values(WORD_TABLES[language])).toContain(line);
        expect(line).not.toContain(TOKEN);
        expect(line).not.toContain("ftp");
      }
    }
    setWordsLanguage("zh-Hans");
    expect(refusalLine("noToken")).toBe("缺少 token");
    expect(JSON.stringify(read)).not.toContain(TOKEN);
  });
});
