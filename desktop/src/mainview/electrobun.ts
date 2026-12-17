// The window's side of the shell's RPC. Only this file and `src/bun/index.ts`
// import Electrobun.
import { Electroview } from "electrobun/view";
import type { RPCSchema } from "electrobun/main";
import type { Host, HostEvent, ShellRequests } from "../shared/host";

type HostRPC = {
  bun: RPCSchema<{ requests: ShellRequests; messages: Record<string, never> }>;
  webview: RPCSchema<{ requests: Record<string, never>; messages: { hostEvent: HostEvent } }>;
};

/** The shell as Electrobun's RPC gives it; only `main.tsx` calls this. */
export function electrobunHost(): Host {
  const listeners = new Set<(event: HostEvent) => void>();
  const rpc = Electroview.defineRPC<HostRPC>({
    maxRequestTime: 60_000,
    handlers: {
      requests: {},
      messages: {
        hostEvent: (event) => {
          for (const listener of [...listeners]) listener(event);
        },
      },
    },
  });
  const view = new Electroview({ rpc });
  const shell = () => {
    if (view.rpc === undefined) throw new Error("the shell is not connected");
    return view.rpc.request;
  };
  return {
    ensureServer: async () => shell().ensureServer({}),
    pair: async (input) => shell().pair(input),
    useLocal: async () => shell().useLocal({}),
    choice: async () => shell().choice({}),
    fetch: async (request) => shell().fetch(request),
    cancel: async (id) => {
      await shell().cancel({ id });
    },
    updateState: async () => shell().updateState({}),
    checkForUpdates: async () => shell().checkForUpdates({}),
    restartForUpdate: async () => {
      await shell().restartForUpdate({});
    },
    openInboxLink: async (item) => (await shell().openInboxLink({ item })).opened,
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
