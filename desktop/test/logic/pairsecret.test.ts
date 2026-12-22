// A token a person pastes to pair never reaches an error line or a log (261219-drtm part 4).
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Session, type SessionPorts } from "../../src/logic/session";

const REMOTE = "http://10.0.0.5:8766";
const SECRET = "operad_SECRET_0123456789";

const logged: string[] = [];
const spies: { mockRestore(): void }[] = [];
beforeEach(() => {
  logged.length = 0;
  for (const method of ["log", "error", "warn", "info", "debug"] as const) {
    spies.push(spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" "))));
  }
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

/** A session whose server answers as `answer` says, and whose keychain and settings are in memory. */
function sessionWith(answer: (url: string) => Promise<Response>) {
  const kept = new Map<string, string>();
  const ports: SessionPorts = {
    readChoice: () => Promise.resolve({ kind: "local" }),
    writeChoice: () => Promise.resolve(),
    keychain: {
      get: () => Promise.resolve(null),
      set: (server, token) => {
        kept.set(server, token);
        return Promise.resolve();
      },
      delete: () => Promise.resolve(),
    },
    local: () => Promise.resolve({ state: "declined" }),
    fetch: (url) => answer(url),
  };
  return { session: new Session(ports), kept };
}

const inputs = [
  { name: "a link", input: { link: `operad://pair?url=${encodeURIComponent(REMOTE)}&token=${SECRET}` } },
  { name: "an address and a token", input: { address: "10.0.0.5:8766", token: SECRET } },
  { name: "a link with an address and a token beside it", input: { link: `operad://pair?url=${encodeURIComponent(REMOTE)}&token=${SECRET}`, address: "10.0.0.9", token: "other" } },
];

for (const { name, input } of inputs) {
  test(`pairing by ${name}: a server that refuses and echoes the token, one that is not there, and one that fails: no line has the token, nothing is kept`, async () => {
    const echoing = sessionWith(() => Promise.resolve(Response.json({ message: `the token ${SECRET} is not known` }, { status: 401 })));
    const refused = await echoing.session.pair(input);
    expect(refused?.state).toBe("unpaired");
    expect(JSON.stringify(refused)).not.toContain(SECRET);
    expect(refused?.state === "unpaired" ? refused.message : "").toBe("the token … is not known");
    expect(echoing.kept.size).toBe(0);

    const down = sessionWith(() => Promise.reject(new Error(`connect to ${REMOTE} failed with ${SECRET}`)));
    const failed = await down.session.pair(input);
    expect(failed?.state).toBe("failed");
    expect(JSON.stringify(failed)).not.toContain(SECRET);
    expect(down.kept.size).toBe(0);

    const broken = sessionWith(() => Promise.resolve(Response.json({ message: `error for ${SECRET}` }, { status: 500 })));
    expect(JSON.stringify(await broken.session.pair(input))).not.toContain(SECRET);
    expect(logged.join("\n")).not.toContain(SECRET);
  });
}

test("a link or an address that cannot be read gives a line without the token", async () => {
  const { session } = sessionWith(() => Promise.resolve(Response.json({})));
  const badLink = await session.pair({ link: `operad://pair?token=${SECRET}` });
  expect(badLink?.state).toBe("failed");
  expect(JSON.stringify(badLink)).not.toContain(SECRET);
  const badAddress = await session.pair({ address: "ftp://x", token: SECRET });
  expect(badAddress).toEqual({ state: "failed", message: '"ftp://x" is not an http address' });
  const echoedInAddress = await session.pair({ address: `ftp://${SECRET}`, token: SECRET });
  expect(JSON.stringify(echoedInAddress)).not.toContain(SECRET);
  expect(logged.join("\n")).not.toContain(SECRET);
});
