// Headless tests of the camera on Pair (`nsh test scanner.test.tsx`): the frame of the board, a code that pairs, the
// refusals of anything else in words of the table, the page without a camera, in the light, dark and paper themes and
// in Chinese. The camera is a stand-in: `nsh-qr`'s `Scanner.prepare` answers, and the test sends the native component's
// events (a headless run draws no camera). The server is the stand-in of ./stand-in.ts; the token is a made-up word.
import { expect, open, test, type App } from "nsh/test";
import { pairLink } from "../../src/connection/link";
import { makeStandIn, routes, SERVER, TOKEN, type StandIn } from "./stand-in";

const SERVICE = "io.operad.ios.next";

interface Options {
  readonly camera?: string | "fails";
  readonly theme?: string;
  readonly languages?: string[];
  readonly keychain?: Map<string, string>;
}

function openApp(w: StandIn, options: Options = {}): Promise<App> {
  const keychain = options.keychain ?? new Map<string, string>();
  const camera = options.camera ?? "ready";
  return open("./App.tsx", {
    platform: "ios",
    clock: { time: Date.UTC(2026, 11, 19, 12, 0, 0) },
    storage: options.theme === undefined ? null : { theme: options.theme },
    network: routes(w),
    ...(options.languages === undefined ? {} : { localeSettings: { languages: options.languages } }),
    modules: {
      "nsh-keychain": {
        "Keychain.get": (service: string, account: string) => (service === SERVICE ? (keychain.get(account) ?? null) : null),
        "Keychain.set": (service: string, account: string, value: string) => {
          if (service === SERVICE) keychain.set(account, value);
        },
        "Keychain.delete": (service: string, account: string) => {
          if (service === SERVICE) keychain.delete(account);
        },
      },
      "nsh-qr": {
        "Scanner.prepare": () => {
          if (camera === "fails") throw new Error("the camera could not be reached");
          return camera;
        },
      },
    },
  });
}

const link = (address: string = SERVER, token: string = TOKEN): string => pairLink(address, token);

test("with a camera the frame of the board Pair is drawn: 300 tall, radius 16, on its dark ground, with its line, and the camera runs", async () => {
  const app = await openApp(makeStandIn());
  await app.waitFor("id:scanner-frame");
  expect(app.layout("id:scanner-frame")?.height).toBe(300);
  expect(JSON.stringify(app.viewStyle("id:scanner-frame")).toLowerCase()).toContain("#1a1a1e");
  expect(app.texts()).toContain("Pair");
  expect(app.texts().join(" ")).toContain("Scan the code");
  expect(app.nativeProps("id:camera")).toEqual({ name: "operad.qr-scanner", props: { active: true } });
  // The typed fields stay under it.
  expect(app.shows("id:address")).toBe(true);
  expect(app.shows("id:token")).toBe(true);
});

test("a code that is the pairing link pairs at once, and the token is kept only once the server takes it", async () => {
  const w = makeStandIn();
  const keychain = new Map<string, string>();
  const app = await openApp(w, { keychain });
  await app.waitFor("id:camera");
  await app.nativeEvent("id:camera", "scan", { text: link() });
  await app.waitFor("id:inbox");
  expect(keychain.get(SERVER)).toBe(TOKEN);
  expect(JSON.parse(app.storage()["settings"] ?? "{}")).toEqual({ address: SERVER });
  expect(app.shows("id:scanner")).toBe(false);
});

test("a code the server does not take shows the server's line, keeps the camera, and the token is not kept", async () => {
  const w = makeStandIn();
  const keychain = new Map<string, string>();
  const app = await openApp(w, { keychain });
  await app.waitFor("id:camera");
  await app.nativeEvent("id:camera", "scan", { text: link(SERVER, "a-wrong-token") });
  await app.waitFor("id:pair-problem");
  expect(app.texts()).toContain("the token is not known");
  expect(app.texts().join(" ")).not.toContain("a-wrong-token");
  expect(keychain.size).toBe(0);
  expect(app.nativeProps("id:camera")?.props).toEqual({ active: true });
});

test("anything else a camera reads is refused in a word of the table, never shows what it read, makes no request, and the next code can pair", async () => {
  const w = makeStandIn();
  const app = await openApp(w);
  await app.waitFor("id:camera");
  const secret = "operad://settings?token=secret-token-9";
  const lines: Array<[string, string]> = [
    ["hello world", "this is not a link"],
    ["https://example.com/pair?token=secret-token-9", "this is not an operad:// link"],
    [secret, "this link does not point at pairing"],
    ["operad://pair?token=secret-token-9", "the address is missing"],
    ["operad://pair?url=ftp%3A%2F%2Fa&token=secret-token-9", "the address must be http or https with a host"],
    [`operad://pair?url=${encodeURIComponent(SERVER)}`, "the token is missing"],
  ];
  for (const [text, line] of lines) {
    await app.nativeEvent("id:camera", "scan", { text });
    await app.waitFor("id:pair-problem");
    expect(app.texts()).toContain(line);
    expect(app.texts().join(" ")).not.toContain("secret-token-9");
  }
  expect(w.seen).toEqual([]);
  // Typing clears the line; a good code pairs.
  await app.type("id:address", "x");
  expect(app.shows("id:pair-problem")).toBe(false);
  await app.nativeEvent("id:camera", "scan", { text: link() });
  await app.waitFor("id:inbox");
});

for (const [camera, why] of [
  ["unavailable", "a phone without a camera (the simulator)"],
  ["denied", "a person who does not allow the camera"],
  ["fails", "a camera that cannot be asked"],
] as const) {
  test(`${why}: no frame and no line are drawn, and typing the address and token pairs`, async () => {
    const w = makeStandIn();
    const keychain = new Map<string, string>();
    const app = await openApp(w, { camera, keychain });
    await app.waitFor("id:pair");
    await app.waitFor("id:address");
    expect(app.shows("id:scanner")).toBe(false);
    expect(app.shows("id:scanner-frame")).toBe(false);
    expect(app.texts().join(" ")).not.toContain("Scan the code");
    await app.type("id:address", SERVER);
    await app.type("id:token", TOKEN);
    await app.press("id:pair-button");
    await app.waitFor("id:inbox");
    expect(keychain.get(SERVER)).toBe(TOKEN);
  });
}

test("a camera that says it cannot show takes its frame away", async () => {
  const app = await openApp(makeStandIn());
  await app.waitFor("id:camera");
  await app.nativeEvent("id:camera", "state", { state: "denied" });
  expect(app.shows("id:scanner-frame")).toBe(false);
  expect(app.shows("id:address")).toBe(true);
});

test("the camera's frame in the dark and the paper themes keeps its dark ground, and its line follows the sheet", async () => {
  for (const [theme, sheet] of [
    ["dark", "#1c1c21"],
    ["paper", "#fbf8f2"],
  ] as const) {
    const app = await openApp(makeStandIn(), { theme });
    await app.waitFor("id:scanner-frame");
    expect(JSON.stringify(app.viewStyle("id:pair")).toLowerCase()).toContain(sheet);
    expect(JSON.stringify(app.viewStyle("id:scanner-frame")).toLowerCase()).toContain("#1a1a1e");
    app.dispose();
  }
});

test("in Chinese the line and a refusal are Chinese, and they never show what was read", async () => {
  const app = await openApp(makeStandIn(), { languages: ["zh-Hans"] });
  await app.waitFor("id:scanner-frame");
  expect(app.texts().join(" ")).toContain("扫描");
  await app.nativeEvent("id:camera", "scan", { text: "https://example.com/?token=secret-token-9" });
  await app.waitFor("id:pair-problem");
  expect(app.texts()).toContain("这不是 operad:// 链接");
  expect(app.texts().join(" ")).not.toContain("secret-token-9");
});
