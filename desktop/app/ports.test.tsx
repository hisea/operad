// `nsh test`: ./ports.ts against a temporary home folder, with the native
// modules it reaches stubbed: the files, the question, the command, the
// keychain and the server.
import { expect, open, test } from "nsh/test";

const HOME = "/tmp/operad-desktop-ports-home";
const SETTINGS = `${HOME}/Library/Application Support/operad-desktop/desktop.json`;
const SERVE = `${HOME}/.operad-next/serve.json`;
const LOCAL = "http://127.0.0.1:8766";
const REMOTE = "http://10.0.0.5:8766";

interface World {
  readonly files: Map<string, string>;
  readonly items: Map<string, string>;
  readonly ran: string[][];
  asked: number;
  /** The settings text when the person was asked. */
  settingsWhenAsked?: string;
  answer: "yes" | "no";
}

function world(): World {
  return { files: new Map(), items: new Map(), ran: [], asked: 0, answer: "yes" };
}

async function openPorts(w: World) {
  const app = await open("./ports-check.tsx", {
    platform: "macos",
    clock: {},
    network: {
      [`GET ${LOCAL}/v1/projects`]: { status: 200, body: { projects: [] } },
      [`GET ${REMOTE}/v1/projects`]: { status: 200, body: { projects: [] } },
    },
    modules: {
      os: { homedir: () => HOME },
      "fs/promises": {
        readFile: async (path: string) => {
          await Promise.resolve();
          const text = w.files.get(path);
          if (text === undefined) throw Object.assign(new Error("no such file"), { code: "ENOENT" });
          return text;
        },
        writeFile: async (path: string, text: string) => {
          await Promise.resolve();
          w.files.set(path, text);
        },
        mkdir: async () => {
          await Promise.resolve();
        },
        readdir: async () => [],
      },
      process: {
        env: {},
        run: async (command: string, args: string[]) => {
          w.ran.push([command, ...args]);
          await Promise.resolve();
          if (args[1] === "install") {
            w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
            return { code: 0, stdout: "installed", stderr: "" };
          }
          return { code: 0, stdout: "t-local\n", stderr: "" };
        },
      },
      "nsh-keychain": {
        "Keychain.get": async (service: string, account: string) => {
          expect(service).toBe("io.operad.desktop");
          return w.items.get(account) ?? null;
        },
        "Keychain.set": async (service: string, account: string, token: string) => {
          expect(service).toBe("io.operad.desktop");
          w.items.set(account, token);
        },
        "Keychain.delete": async (service: string, account: string) => {
          expect(service).toBe("io.operad.desktop");
          w.items.delete(account);
        },
      },
      "nsh/base": {
        "AlertDialog.show": async () => {
          w.asked += 1;
          w.settingsWhenAsked = w.files.get(SETTINGS);
          await Promise.resolve();
          return { action: w.answer };
        },
      },
    },
  });
  return app;
}

test("runs ports against a temporary home, writing desktop.json and asking once after recording it", async () => {
  const w = world();
  const app = await openPorts(w);
  await app.press("id:ask");
  await app.waitUntil(() => app.texts().some((line) => line.includes("ask done") && line.includes('"after":false')));
  expect(w.asked).toBe(1);
  expect(JSON.parse(w.settingsWhenAsked ?? "{}")).toEqual({ askedService: true });
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ askedService: true });
  expect(w.items.get(LOCAL)).toBe("t-local");
  expect(w.ran).toEqual([
    ["operad", "serve", "install"],
    ["operad", "serve", "token", "--client", "operad desktop"],
  ]);

  await app.press("id:sidebar");
  await app.waitUntil(() => app.texts().some((line) => line.includes("sidebar done")));
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({ askedService: true, sidebarClosed: true });
});

test("puts two settings updates in order so both keys stay in desktop.json", async () => {
  const w = world();
  const app = await openPorts(w);
  await app.press("id:both");
  await app.waitFor("text:both done");
  expect(JSON.parse(w.files.get(SETTINGS) ?? "{}")).toEqual({
    sidebarClosed: true,
    address: REMOTE,
  });
});
