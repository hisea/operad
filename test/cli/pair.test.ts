import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { startServe, type RunningServe } from "../../src/cli/serve.ts";
import { main, createPairClientToken, PAIR_CLIENT, type CliIo, type MainOptions } from "../../src/cli/main.ts";
import { CLIENT_TOKEN_OBJECT_TYPE, createClientToken, listClientTokens, pairLink, verifyClientToken } from "../../src/connection/index.ts";
import { openStore, type Store } from "../../src/store/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { decode, matrixFromRender } from "./qr-decode.ts";

interface Output {
  readonly io: CliIo;
  text(): string;
  errors(): string;
}

function capture(): Output {
  let out = "";
  let err = "";
  return {
    io: {
      write: (text) => {
        out += text;
      },
      error: (text) => {
        err += text;
      },
    },
    text: () => out,
    errors: () => err,
  };
}

const storeOf = (home: string) => openStore({ path: join(home, "store.sqlite") });

const run = (args: readonly string[], options: MainOptions): Promise<number> => main(args, {}, options);

function tokenFromText(text: string): string {
  const line = text.split("\n").find((item) => item.startsWith("token "));
  if (line === undefined) throw new Error("the output has no token line");
  return line.slice("token ".length);
}

async function listProjects(origin: string, token: string): Promise<number> {
  const response = await fetch(`${origin}/v1/projects`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return response.status;
}

const running: RunningServe[] = [];

async function start(home: string): Promise<RunningServe> {
  const serve = await startServe({ home, port: 0, log: () => undefined });
  running.push(serve);
  return serve;
}

afterAll(async () => {
  for (const serve of running.splice(0)) await serve.stop();
  await cleanupTempRoots();
});

describe("operad pair", () => {
  test("writes a token the HTTP interface accepts whether the server runs or not", async () => {
    const home = await tempRoot();
    const before = capture();
    expect(
      await run(["pair", "--url", "http://127.0.0.1:9000", "--show-token"], {
        home,
        io: before.io,
        isTTY: false,
      }),
    ).toBe(0);
    const first = tokenFromText(before.text());

    const serve = await start(home);
    const origin = new URL(serve.url).origin;
    expect(await listProjects(origin, first)).toBe(200);

    const whileRunning = capture();
    expect(
      await run(["pair", "--url", origin, "--show-token"], {
        home,
        io: whileRunning.io,
        isTTY: false,
      }),
    ).toBe(0);
    const second = tokenFromText(whileRunning.text());
    expect(second).not.toBe(first);
    expect(await listProjects(origin, second)).toBe(200);
    expect(await listProjects(origin, first)).toBe(200);
  });

  test("--show-token prints the token as text and the default prints only the QR code", async () => {
    const home = await tempRoot();
    const url = "http://192.168.1.20:9000";
    const shown = capture();
    expect(
      await run(["pair", "--url", url, "--show-token"], {
        home,
        io: shown.io,
        isTTY: false,
      }),
    ).toBe(0);
    const lines = shown.text().split("\n");
    expect(lines.slice(0, 3).map((line) => line.split(" ")[0])).toEqual(["url", "token", "link"]);
    expect(lines[0]).toBe(`url ${url}`);
    const token = tokenFromText(shown.text());
    const store = storeOf(home);
    try {
      expect(verifyClientToken(store, token)).toMatchObject({ client: "operad app" });
    } finally {
      store.close();
    }
    expect(lines[2]).toBe(`link ${pairLink(url, token)}`);
    expect(shown.text()).not.toContain("\u001b[30;47m");

    const homeDefault = await tempRoot();
    const plain = capture();
    expect(
      await run(["pair", "--url", url], {
        home: homeDefault,
        io: plain.io,
        isTTY: true,
      }),
    ).toBe(0);
    const decoded = decode(matrixFromRender(plain.text())).text;
    const link = new URL(decoded);
    const qrToken = link.searchParams.get("token") ?? "";
    expect(qrToken).toMatch(/^operad_/);
    expect(plain.text()).not.toContain(qrToken);
    expect(plain.text()).not.toContain("token ");
    const defaultStore = storeOf(homeDefault);
    try {
      expect(verifyClientToken(defaultStore, qrToken)).toMatchObject({ client: "operad app" });
    } finally {
      defaultStore.close();
    }
  });

  test("the QR payload decodes to the paired address and token", async () => {
    const home = await tempRoot();
    const output = capture();
    expect(
      await run(["pair", "--url", "https://mac.tail1234.ts.net/"], {
        home,
        io: output.io,
        isTTY: true,
      }),
    ).toBe(0);
    const decoded = decode(matrixFromRender(output.text()));
    const url = "https://mac.tail1234.ts.net";
    const link = new URL(decoded.text);
    expect(link.protocol).toBe("operad:");
    expect(link.hostname).toBe("pair");
    expect(link.searchParams.get("url")).toBe(url);
    const token = link.searchParams.get("token") ?? "";
    expect(decoded.text).toBe(pairLink(url, token));
    const store = storeOf(home);
    try {
      expect(verifyClientToken(store, token)).toBeDefined();
    } finally {
      store.close();
    }
  });

  test("without a terminal it needs --show-token and prints no token; without --url it uses the home port", async () => {
    const home = await tempRoot();
    const refused = capture();
    expect(
      await run(["pair", "--url", "http://127.0.0.1:9000"], {
        home,
        io: refused.io,
        isTTY: false,
      }),
    ).toBe(2);
    expect(refused.errors()).toContain("--show-token");
    expect(refused.text()).toBe("");
    expect(refused.errors()).not.toContain("operad_");

    const named = capture();
    expect(
      await run(["pair", "--port", "9000", "--show-token"], {
        home,
        io: named.io,
        isTTY: false,
      }),
    ).toBe(0);
    expect(named.text().split("\n")[0]).toBe("url http://127.0.0.1:9000");

    for (const bad of ["not a url", "ftp://host", "http://user:pw@host", "http://host?x=1"]) {
      const output = capture();
      expect(
        await run(["pair", "--url", bad, "--show-token"], {
          home,
          io: output.io,
          isTTY: false,
        }),
      ).toBe(2);
      expect(output.text()).toBe("");
      expect(output.errors()).not.toContain("operad_");
    }
  });

  test("a name taken between lookup and insert makes pair pick the next numbered name", async () => {
    const home = await tempRoot();
    const store = storeOf(home);
    try {
      let raced = false;
      const racing: Store = {
        append: (facts, options) => store.append(facts, options),
        read: (options) => store.read(options),
        readSync: (options) => store.readSync(options),
        watch: (listener, options) => store.watch(listener, options),
        lastSeq: () => store.lastSeq(),
        put: (type, id, data, cause) => store.put(type, id, data, cause),
        insert: (type, id, data, cause) => store.insert(type, id, data, cause),
        update: (type, id, change, cause) => store.update(type, id, change, cause),
        get: (type, id) => {
          const found = store.get(type, id);
          if (!raced && type === CLIENT_TOKEN_OBJECT_TYPE && id === PAIR_CLIENT) {
            raced = true;
            createClientToken(store, { client: PAIR_CLIENT });
          }
          return found;
        },
        list: (type, options) => store.list(type, options),
        purge: (objects, cause) => store.purge(objects, cause),
        archivable: (options) => store.archivable(options),
        emptyFacts: (seqs, beforeCommit) => store.emptyFacts(seqs, beforeCommit),
        remove: (type, id, cause) => store.remove(type, id, cause),
        putMany: (writes, cause) => store.putMany(writes, cause),
        versions: (type) => store.versions(type),
        changedIds: (type, after) => store.changedIds(type, after),
        latestSeqs: (type, after) => store.latestSeqs(type, after),
        changeStamp: (type) => store.changeStamp(type),
        snapshot: (work) => store.snapshot(work),
        close: () => store.close(),
      };
      const token = createPairClientToken(racing);
      expect(verifyClientToken(store, token)?.client).toBe("operad app 2");
      expect(listClientTokens(store).map((item) => item.client).sort()).toEqual(["operad app", "operad app 2"]);
    } finally {
      store.close();
    }
  });

  test("a second pair gets its own name and keeps the first token working", async () => {
    const home = await tempRoot();
    const url = "http://127.0.0.1:9000";
    const first = capture();
    expect(await run(["pair", "--url", url, "--show-token"], { home, io: first.io, isTTY: false })).toBe(0);
    const firstToken = tokenFromText(first.text());
    const second = capture();
    expect(await run(["pair", "--url", url, "--show-token"], { home, io: second.io, isTTY: false })).toBe(0);
    const secondToken = tokenFromText(second.text());
    const store = storeOf(home);
    try {
      expect(verifyClientToken(store, firstToken)?.client).toBe("operad app");
      expect(verifyClientToken(store, secondToken)?.client).toBe("operad app 2");
    } finally {
      store.close();
    }
    const serve = await start(home);
    const origin = new URL(serve.url).origin;
    expect(await listProjects(origin, firstToken)).toBe(200);
    expect(await listProjects(origin, secondToken)).toBe(200);

    const named = capture();
    expect(
      await run(["pair", "--url", url, "--name", "phone", "--show-token"], {
        home,
        io: named.io,
        isTTY: false,
      }),
    ).toBe(0);
    const namedToken = tokenFromText(named.text());
    const names = storeOf(home);
    try {
      expect(verifyClientToken(names, namedToken)?.client).toBe("phone");
    } finally {
      names.close();
    }

    const duplicate = capture();
    expect(
      await run(["pair", "--url", url, "--name", "phone", "--show-token"], {
        home,
        io: duplicate.io,
        isTTY: false,
      }),
    ).toBe(2);
    expect(duplicate.errors()).toContain("already exists");
    expect(await listProjects(origin, namedToken)).toBe(200);
  });
});
