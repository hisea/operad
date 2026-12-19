// `nsh test` builds a headless runner with the module: the node and the
// loopback proxy are faked, so a test never touches a tailnet or a device.
import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";

const PROXY = "http://127.0.0.1:49999";
const SECRET = "check-secret";
const TARGET = "https://server.example.ts.net";
const LOGIN_URL = "https://login.tailscale.com/a/example";

test("starts a node, shows its login URL, makes a request through the proxy and reads an event", async () => {
  const seen: Array<{ readonly secret: string; readonly target: string }> = [];
  let startedHostname = "";
  let startedControlUrl = "";
  const guard =
    (answer: (request: StubRequest) => StubResponse) =>
    (request: StubRequest): StubResponse => {
      const secret = request.headers["x-nsh-tailnet-secret"] ?? "";
      const target = request.headers["x-nsh-tailnet-target"] ?? "";
      seen.push({ secret, target });
      if (secret !== SECRET) return { status: 403, body: "forbidden" };
      if (target !== TARGET) return { status: 400, body: "invalid target" };
      return answer(request);
    };
  const routes: Record<string, (request: StubRequest) => StubResponse> = {
    [`GET ${PROXY}/api/hello`]: guard(() => ({ body: "hello from tailnet" })),
    [`GET ${PROXY}/api/events`]: guard((request) => {
      expect(request.headers["accept"]).toContain("text/event-stream");
      return {
        headers: { "content-type": "text/event-stream" },
        body: "id: 1\ndata: hello event\n\n",
        open: true,
      };
    }),
  };
  const app = await open("./App.tsx", {
    network: routes,
    modules: {
      "nsh-tailnet": {
        "Tailnet.isLinked": () => true,
        "Tailnet.start": (hostname: string, controlUrl: string) => {
          startedHostname = hostname;
          startedControlUrl = controlUrl;
          return { proxyUrl: PROXY, secret: SECRET };
        },
        "Tailnet.status": () => ({ backendState: "NeedsLogin", authUrl: LOGIN_URL }),
        "Tailnet.stop": () => undefined,
        "Tailnet.logOut": () => undefined,
        "Tailnet.dropSession": () => undefined,
      },
    },
  });

  expect(app.texts()).toContain("linked: true");
  await app.press("Start node");
  await app.waitFor(`text:login: ${LOGIN_URL}`);
  await app.waitFor("text:reply: 200 hello from tailnet");
  expect(startedHostname).toBe("phone");
  expect(startedControlUrl).toBe("https://controlplane.tailscale.com");
  expect(seen).toEqual([{ secret: SECRET, target: TARGET }]);

  await app.press("Read events");
  await app.waitFor("text:event: hello event");
  expect(seen).toEqual([
    { secret: SECRET, target: TARGET },
    { secret: SECRET, target: TARGET },
  ]);
});
