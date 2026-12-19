// A small use of the tailnet module, for `nsh test`: it starts a node, shows
// the login URL, makes one request through the loopback proxy and reads one
// event from an event stream. The test fakes the module and the proxy.
import { mount, signal, Text, View } from "nsh";
import { Tailnet, type ProxyInfo } from "nsh-tailnet";

const CONTROL_URL = "https://controlplane.tailscale.com";
const TARGET = "https://server.example.ts.net";

async function readFirstEvent(response: Response): Promise<string | undefined> {
  const body = response.body;
  if (body === null) return undefined;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (!text.includes("\n\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value !== undefined) text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  for (const line of text.split("\n")) {
    if (line.startsWith("data:")) return line.slice(5).trim();
  }
  return undefined;
}

const linked = signal("linked: checking");
void Promise.resolve(Tailnet.isLinked()).then((value) => {
  linked.set(`linked: ${String(value)}`);
});

function App() {
  const login = signal("login: none");
  const reply = signal("reply: none");
  const event = signal("event: none");
  const proxy = signal<ProxyInfo | undefined>(undefined);

  const start = async (): Promise<void> => {
    const info = await Tailnet.start("phone", CONTROL_URL);
    proxy.set(info);
    const status = await Tailnet.status();
    login.set(`login: ${status.authUrl ?? "none"}`);
    const response = await fetch(`${info.proxyUrl}/api/hello`, {
      headers: {
        "X-Nsh-Tailnet-Secret": info.secret,
        "X-Nsh-Tailnet-Target": TARGET,
      },
    });
    reply.set(`reply: ${response.status} ${await response.text()}`);
  };

  const readEvents = async (): Promise<void> => {
    const info = proxy();
    if (info === undefined) return;
    const controller = new AbortController();
    const response = await fetch(`${info.proxyUrl}/api/events`, {
      headers: {
        Accept: "text/event-stream",
        "X-Nsh-Tailnet-Secret": info.secret,
        "X-Nsh-Tailnet-Target": TARGET,
      },
      signal: controller.signal,
    });
    const data = await readFirstEvent(response);
    controller.abort();
    event.set(`event: ${data ?? "none"}`);
  };

  return (
    <View style={{ flex: 1, gap: 8, padding: 16 }}>
      <Text>{linked()}</Text>
      <Text onPress={() => void start()}>Start node</Text>
      <Text testID="login">{login()}</Text>
      <Text testID="reply">{reply()}</Text>
      <Text onPress={() => void readEvents()}>Read events</Text>
      <Text testID="event">{event()}</Text>
    </View>
  );
}

mount(() => <App />);
