import type { McpListener, McpListenerStarter } from "../src/connection/index.ts";

function hostOf(value: string): string {
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end < 0 ? value : value.slice(1, end);
  }
  return value.split(":")[0] ?? value;
}

/**
 * A listener starter for a test: one real loopback server stands in for every
 * configured address. A request whose Host names one of those addresses gets
 * that listener's requestIP, so a configured private address looks remote.
 */
export function injectableListen(): {
  readonly listen: McpListenerStarter;
  readonly hosts: readonly string[];
} {
  const hosts: string[] = [];
  const listeners = new Map<string, { readonly fetch: (request: Request, self: McpListener) => Promise<Response>; readonly self: McpListener }>();
  let real: Bun.Server<undefined> | undefined;
  let stopping: Promise<void> | undefined;

  const stop = (): Promise<void> => {
    if (real === undefined) return Promise.resolve();
    stopping ??= real.stop(true);
    return stopping;
  };

  const listen: McpListenerStarter = (input) => {
    hosts.push(input.hostname);
    const self: McpListener = {
      hostname: input.hostname,
      get port() {
        return real?.port ?? input.port;
      },
      requestIP: (request) =>
        input.hostname === "127.0.0.1"
          ? (real?.requestIP(request) ?? null)
          : { address: input.hostname },
      timeout: (request, seconds) => {
        real?.timeout(request, seconds);
      },
      stop,
    };
    listeners.set(input.hostname, { fetch: input.fetch, self });
    if (real === undefined) {
      const first = input.hostname;
      real = Bun.serve({
        hostname: "127.0.0.1",
        port: input.port,
        fetch: (request) => {
          const host = hostOf(request.headers.get("host") ?? new URL(request.url).hostname);
          const found = listeners.get(host) ?? listeners.get(first);
          if (found === undefined) return Promise.resolve(new Response("no listener", { status: 500 }));
          return found.fetch(request, found.self);
        },
      });
    }
    return self;
  };
  return { listen, hosts };
}
