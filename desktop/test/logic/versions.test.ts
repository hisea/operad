import { describe, expect, test } from "bun:test";
import type { RunningVersion } from "../../src/api/operad-api";
import { ServerVersion, versionLines, versionText, type Versions } from "../../src/logic/versions";

const computer = (version: string | undefined) => ({ name: "This computer", version });

describe("the version lines at the bottom of Settings", () => {
  const cases: readonly { readonly name: string; readonly given: Versions; readonly lines: readonly string[]; readonly copied: string }[] = [
    {
      name: "both",
      given: { app: "0.7.2792", server: computer("0.7.2792") },
      lines: ["operad|0.7.2792", "This computer|0.7.2792"],
      copied: "operad 0.7.2792, This computer 0.7.2792",
    },
    {
      name: "each shows its own number",
      given: { app: "0.7.2790", server: { name: "http://studio:8766", version: "0123456789ab" } },
      lines: ["operad|0.7.2790", "http://studio:8766|0123456789ab"],
      copied: "operad 0.7.2790, http://studio:8766 0123456789ab",
    },
    { name: "not connected", given: { app: "0.7.2792", server: undefined }, lines: ["operad|0.7.2792"], copied: "operad 0.7.2792" },
    { name: "a server that does not say", given: { app: "0.7.2792", server: computer(undefined) }, lines: ["operad|0.7.2792"], copied: "operad 0.7.2792" },
    { name: "an empty answer", given: { app: "0.7.2792", server: computer("") }, lines: ["operad|0.7.2792"], copied: "operad 0.7.2792" },
    { name: "a bundle without a version", given: { app: null, server: computer("0.7.1") }, lines: ["This computer|0.7.1"], copied: "This computer 0.7.1" },
  ];
  for (const one of cases) {
    test(one.name, () => {
      const lines = versionLines(one.given);
      expect(lines.map((line) => `${line.name}|${line.version}`)).toEqual([...one.lines]);
      expect(versionText(lines)).toBe(one.copied);
    });
  }
});

describe("the server's version", () => {
  /** A client whose answers the test gives one by one. */
  function held() {
    const pending: { readonly resolve: (answer: RunningVersion) => void; readonly reject: (error: Error) => void }[] = [];
    const client = {
      readVersion: (): Promise<RunningVersion> =>
        new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
        }),
    };
    const seen: (string | undefined)[] = [];
    const version = new ServerVersion((value) => seen.push(value));
    return { client, pending, seen, version };
  }

  test("is forgotten at once and then what the server says, without control characters", async () => {
    const { client, pending, seen, version } = held();
    const read = version.read(client);
    expect(seen).toEqual([undefined]);
    pending[0]?.resolve({ version: "0.7.2\u001b" });
    await read;
    expect(seen).toEqual([undefined, "0.7.2"]);
  });

  test("an older server that refuses the route stays unknown", async () => {
    const { client, pending, seen, version } = held();
    const read = version.read(client);
    pending[0]?.reject(new Error("not found"));
    await read;
    expect(seen).toEqual([undefined]);
  });

  test("an answer of an earlier reading is dropped, also after the server is gone", async () => {
    const { client, pending, seen, version } = held();
    const first = version.read(client);
    const second = version.read(client);
    pending[1]?.resolve({ version: "2.0.0" });
    pending[0]?.resolve({ version: "1.0.0" });
    await Promise.all([first, second]);
    expect(seen).toEqual([undefined, undefined, "2.0.0"]);
    const third = version.read(client);
    await version.read(undefined);
    pending[2]?.resolve({ version: "3.0.0" });
    await third;
    expect(seen.at(-1)).toBeUndefined();
  });
});
