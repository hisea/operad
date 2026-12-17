// `nsh test` builds a headless runner with the module: the keychain is faked,
// so a test never touches the machine's own.
import { expect, open, test } from "nsh/test";

test("keeps, reads and removes a secret by service and account", async () => {
  const items = new Map<string, string>();
  const app = await open("./App.tsx", {
    modules: {
      "nsh-keychain": {
        "Keychain.get": (service: string, account: string) =>
          items.get(`${service}:${account}`) ?? null,
        "Keychain.set": (service: string, account: string, secret: string) =>
          void items.set(`${service}:${account}`, secret),
        "Keychain.delete": (service: string, account: string) =>
          void items.delete(`${service}:${account}`),
      },
    },
  });
  expect(app.texts()).toContain("token: none");
  await app.press("Keep token");
  await app.waitFor("text:token: t-1");
  expect([...items.entries()]).toEqual([["com.example.app:http://127.0.0.1:4777", "t-1"]]);
  await app.press("Remove token");
  await app.waitFor("text:token: none");
  expect(items.size).toBe(0);
});
