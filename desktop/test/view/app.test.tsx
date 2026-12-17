import { afterEach, describe, expect, test } from "bun:test";
import { appears, button, cleanup, fireEvent, render, screen, text } from "./dom";
import { App } from "../../src/mainview/App";
import type { Host, HostEvent, PairInput, ServerState } from "../../src/shared/host";
import { chat, fakeClient, task } from "./fake";

afterEach(() => cleanup());

function fakeHost(first: ServerState): { readonly host: Host; readonly paired: PairInput[]; send(event: HostEvent): void } {
  const listeners = new Set<(event: HostEvent) => void>();
  const paired: PairInput[] = [];
  const running: ServerState = { state: "running", kind: "remote", url: "http://studio.local:8766" };
  const host: Host = {
    ensureServer: async () => first,
    pair: async (input) => {
      paired.push(input);
      return running;
    },
    useLocal: async () => ({ state: "running", kind: "local", url: "http://127.0.0.1:8766" }),
    choice: async () => ({ kind: "local" }),
    fetch: async () => ({ status: 0, headers: {}, body: "" }),
    cancel: async () => undefined,
    updateState: async () => ({ state: "ready", version: "0.7.0", next: "0.7.1" }),
    checkForUpdates: async () => ({ state: "up-to-date", version: "0.7.0" }),
    restartForUpdate: async () => undefined,
    openInboxLink: async () => false,
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { host, paired, send: (event) => [...listeners].forEach((listener) => listener(event)) };
}

describe("the app", () => {
  test("without a token it asks to pair, and pairs with the link", async () => {
    const shell = fakeHost({ state: "unpaired", address: "http://studio.local:8766" });
    const fake = fakeClient({ readInbox: async () => ({ items: [{ kind: "task", task: task() }] }) });
    render(<App host={shell.host} client={fake.client} />);
    const link = await appears(() => screen.queryAllByRole("textbox", { name: "Pairing link" })[0]);
    fireEvent.change(link, { target: { value: "operad://pair?url=http%3A%2F%2Fstudio.local%3A8766&token=operad_x" } });
    fireEvent.click(await button("Pair"));
    expect(await appears(() => (shell.paired.length > 0 ? shell.paired : undefined))).toEqual([
      { link: "operad://pair?url=http%3A%2F%2Fstudio.local%3A8766&token=operad_x" },
    ]);
    // Paired: the inbox opens.
    expect(await text("Fix the login page")).toBeDefined();
    expect(await text("http://studio.local:8766")).toBeDefined();
  });

  test("the tray opens a chat, and a waiting update offers a restart", async () => {
    const shell = fakeHost({ state: "running", kind: "local", url: "http://127.0.0.1:8766" });
    const fake = fakeClient({
      readInbox: async () => ({ items: [] }),
      readChat: async () => chat({ id: "chat-mail", kind: "bot", owner: "mail" }),
      chatEvents: async () => new Promise<Response>(() => undefined),
    });
    render(<App host={shell.host} client={fake.client} />);
    expect(await button("Restart to update 0.7.1")).toBeDefined();
    shell.send({ kind: "open", target: { page: "chat", chat: "chat-mail" } });
    expect((await fake.next("readChat")).args[0]).toBe("chat-mail");
    expect(await text("Bot · mail")).toBeDefined();
  });
});
