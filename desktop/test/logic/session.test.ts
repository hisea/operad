import { describe, expect, test } from "bun:test";
import type { Choice } from "../../src/logic/host";
import { Session, type SessionPorts } from "../../src/logic/session";
import {
  askedOf,
  choiceOf,
  settingsFileIn,
  settingsFolderOf,
  sidebarClosedOf,
  withAsked,
  withChoice,
  withSidebarClosed,
} from "../../src/logic/settings";
import type { Keychain, LocalResult } from "../../src/logic/service";

const REMOTE = "http://10.0.0.5:8766";

function world(options: { choice?: Choice; kept?: [string, string][]; local?: LocalResult } = {}) {
  let choice: Choice = options.choice ?? { kind: "local" };
  const items = new Map<string, string>(options.kept ?? []);
  const sent: string[] = [];
  const locals: boolean[] = [];
  const keychain: Keychain = {
    get: (server) => Promise.resolve(items.get(server) ?? null),
    set: (server, token) => {
      items.set(server, token);
      return Promise.resolve();
    },
    delete: (server) => {
      items.delete(server);
      return Promise.resolve();
    },
  };
  const ports: SessionPorts = {
    readChoice: () => Promise.resolve(choice),
    writeChoice: (next) => {
      choice = next;
      return Promise.resolve();
    },
    keychain,
    local: (ask) => {
      locals.push(ask);
      return Promise.resolve(options.local ?? { state: "running", url: "http://127.0.0.1:8766", token: "t-local" });
    },
    fetch: (url, init) => {
      sent.push(url);
      const token = new Headers(init.headers).get("authorization");
      if (token === "Bearer good") return Promise.resolve(Response.json({ projects: [], bots: [] }));
      return Promise.resolve(Response.json({ message: "the token is not known" }, { status: 401 }));
    },
  };
  return { ports, items, sent, locals, choice: () => choice };
}

describe("Session", () => {
  test("pairs by a pasted link, keeping the token only after the server takes it", async () => {
    const w = world();
    const session = new Session(w.ports);
    const refused = await session.pair({ link: `operad://pair?url=${encodeURIComponent(REMOTE)}&token=bad` });
    expect(refused).toEqual({ state: "unpaired", address: REMOTE, message: "the token is not known" });
    expect(w.items.size).toBe(0);
    expect(w.choice()).toEqual({ kind: "local" });
    expect(session.client()).toBeUndefined();

    const paired = await session.pair({ link: `operad://pair?url=${encodeURIComponent(REMOTE)}&token=good` });
    expect(paired).toEqual({ state: "running", kind: "remote", url: REMOTE });
    expect(w.items.get(REMOTE)).toBe("good");
    expect(w.choice()).toEqual({ kind: "remote", address: REMOTE });
    expect((await session.client()?.listBots())?.bots).toEqual([]);
    expect(w.sent.every((url) => url.startsWith(`${REMOTE}/v1/`))).toBe(true);
  });

  test("pairs by address and token, and refuses what is not an address", async () => {
    const w = world();
    const session = new Session(w.ports);
    expect(await session.pair({ address: "10.0.0.5:8766", token: "good" })).toEqual({ state: "running", kind: "remote", url: REMOTE });
    expect(await session.pair({ address: "ftp://x", token: "good" })).toEqual({ state: "failed", message: '"ftp://x" is not an http address' });
  });

  test("starts on a remote server with its kept token, and shows pairing without one", async () => {
    const kept = world({ choice: { kind: "remote", address: REMOTE }, kept: [[REMOTE, "good"]] });
    expect(await new Session(kept.ports).start(true)).toEqual({ state: "running", kind: "remote", url: REMOTE });
    const none = world({ choice: { kind: "remote", address: REMOTE } });
    expect(await new Session(none.ports).start(true)).toEqual({ state: "unpaired", address: REMOTE });
    expect(none.sent).toEqual([]);
  });

  test("starts on this computer's server, and shows pairing when the person declined it", async () => {
    const w = world();
    expect(await new Session(w.ports).start(false)).toEqual({ state: "running", kind: "local", url: "http://127.0.0.1:8766" });
    expect(w.locals).toEqual([false]);
    const declined = world({ local: { state: "declined" } });
    const session = new Session(declined.ports);
    expect(await session.start(true)).toEqual({ state: "unpaired" });
    expect(session.client()).toBeUndefined();
  });

  test("using this computer again asks, and forgets the other server's token", async () => {
    const w = world({ choice: { kind: "remote", address: REMOTE }, kept: [[REMOTE, "good"]] });
    expect(await new Session(w.ports).useLocal()).toEqual({ state: "running", kind: "local", url: "http://127.0.0.1:8766" });
    expect(w.locals).toEqual([true]);
    expect(w.items.has(REMOTE)).toBe(false);
    expect(w.choice()).toEqual({ kind: "local" });
  });
});

describe("settings", () => {
  test("keeps the choice in desktop.json beside the old app's keys", () => {
    const old = JSON.stringify({ theme: "dark" });
    const remote = withChoice(old, { kind: "remote", address: REMOTE });
    expect(JSON.parse(remote)).toEqual({ theme: "dark", address: REMOTE });
    expect(choiceOf(remote)).toEqual({ kind: "remote", address: REMOTE });
    expect(choiceOf(withChoice(remote, { kind: "local" }))).toEqual({ kind: "local" });
    expect(choiceOf("not json")).toEqual({ kind: "local" });
    expect(choiceOf(undefined)).toEqual({ kind: "local" });
  });

  test("remembers that the person was asked about this computer's server", () => {
    expect(askedOf(undefined)).toBe(false);
    const asked = withAsked(withChoice(undefined, { kind: "remote", address: REMOTE }));
    expect(askedOf(asked)).toBe(true);
    expect(choiceOf(asked)).toEqual({ kind: "remote", address: REMOTE });
  });

  test("remembers whether the sidebar is closed beside other keys", () => {
    expect(sidebarClosedOf(undefined)).toBe(false);
    expect(sidebarClosedOf("not json")).toBe(false);
    const base = JSON.stringify({ askedService: true, theme: { light: "paper" } });
    const closed = withSidebarClosed(base, true);
    expect(sidebarClosedOf(closed)).toBe(true);
    expect(JSON.parse(closed)).toEqual({ askedService: true, theme: { light: "paper" }, sidebarClosed: true });
    const open = withSidebarClosed(closed, false);
    expect(sidebarClosedOf(open)).toBe(false);
    expect(JSON.parse(open)).toEqual({ askedService: true, theme: { light: "paper" }, sidebarClosed: false });
  });

  test("is in the old operad-desktop folder", () => {
    expect(settingsFileIn(settingsFolderOf("macos", "/Users/a"), "macos")).toBe("/Users/a/Library/Application Support/operad-desktop/desktop.json");
    expect(settingsFileIn(settingsFolderOf("windows", "C:\\Users\\a"), "windows")).toBe("C:\\Users\\a\\AppData\\Roaming\\operad-desktop\\desktop.json");
    expect(settingsFolderOf("linux", "/home/a")).toBe("/home/a/.config/operad-desktop");
  });
});
