// `nsh test` builds a headless runner with the module: mermaid runs for
// real; the keychain is faked, so a test never touches the machine's own.
import { expect, open, test } from "nsh/test";

test("keeps, reads and removes a server's token", async () => {
  const items = new Map<string, string>();
  const app = await open("./App.tsx", {
    modules: {
      "operad-desktop-native": {
        "Keychain.get": (server: string) => items.get(server) ?? null,
        "Keychain.set": (server: string, token: string) => void items.set(server, token),
        "Keychain.delete": (server: string) => void items.delete(server),
      },
    },
  });
  expect(app.texts()).toContain("token: none");
  await app.press("Keep token");
  await app.waitFor("text:token: t-1");
  expect([...items.entries()]).toEqual([["http://127.0.0.1:4777", "t-1"]]);
  await app.press("Remove token");
  await app.waitFor("text:token: none");
  expect(items.size).toBe(0);
});

test("draws a mermaid diagram as an image", async () => {
  const app = await open("./App.tsx");
  await app.press("Draw diagram");
  await app.waitFor("text:drawn");
  expect(app.shows("id:diagram")).toBe(true);
});

test("bad mermaid gives the short text and no image", async () => {
  const app = await open("./App.tsx");
  await app.press("Draw bad diagram");
  await app.waitFor("text:the diagram could not be drawn");
  expect(app.shows("id:diagram")).toBe(false);
});
