/**
 * MCP over HTTP (ADR 0002 D10, D11). `POST /mcp` answers one JSON-RPC message
 * and `GET /mcp` is the server-sent event stream of the session's channel
 * messages. Every request needs a session token; nothing logs it.
 */

import type { Chats } from "../chats/index.ts";
import type { Store } from "../store/index.ts";
import { CHANNEL_METHOD, openFeed, type Feed } from "./events.ts";
import { answerMessage, rpcFailure, RPC_ERRORS } from "./mcp.ts";
import { verifySessionToken, type SessionGrant } from "./tokens.ts";
import type { ServedProject } from "./tools.ts";

export const MCP_PATH = "/mcp";

export interface McpServerOptions {
  readonly store: Store;
  readonly chats: Chats;
  readonly projects: readonly ServedProject[];
  /** 0, the default, takes a free port. */
  readonly port?: number | undefined;
  readonly hostname?: string | undefined;
  readonly log?: ((message: string) => void) | undefined;
}

export interface McpServer {
  readonly url: string;
  stop(): Promise<void>;
}

interface Stream {
  readonly close: () => void;
}

function bearer(request: Request): string | undefined {
  const header = request.headers.get("authorization");
  return header === null ? undefined : /^Bearer +(\S+)$/i.exec(header)?.[1];
}

export function startMcpServer(options: McpServerOptions): McpServer {
  const { store, chats, projects } = options;
  const log = options.log ?? ((message: string) => void process.stderr.write(`${message}\n`));
  /** One stream for each session: a newer one replaces the older. */
  const streams = new Map<string, Stream>();

  const events = (token: string, grant: SessionGrant): Response => {
    const encoder = new TextEncoder();
    let feed: Feed | undefined;
    let stream: Stream | undefined;
    const forget = (): void => {
      feed?.close();
      if (streams.get(grant.session) === stream) streams.delete(grant.session);
    };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let open = true;
        stream = {
          close() {
            if (!open) return;
            open = false;
            forget();
            controller.close();
          },
        };
        streams.get(grant.session)?.close();
        streams.set(grant.session, stream);
        controller.enqueue(encoder.encode(": open\n\n"));
        feed = openFeed({
          store,
          chats,
          served: projects,
          grant: () => verifySessionToken(store, token),
          revoked: () => stream?.close(),
          send: (notification) => {
            const message = { jsonrpc: "2.0", method: CHANNEL_METHOD, params: notification };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(message)}\n\n`));
          },
          log,
        });
      },
      cancel() {
        forget();
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  };

  const server = Bun.serve({
    hostname: options.hostname ?? "127.0.0.1",
    port: options.port ?? 0,
    async fetch(request, self) {
      const token = bearer(request);
      const grant = token === undefined ? undefined : verifySessionToken(store, token);
      if (token === undefined || grant === undefined) {
        return new Response("unauthorized", {
          status: 401,
          headers: { "www-authenticate": "Bearer" },
        });
      }
      if (new URL(request.url).pathname !== MCP_PATH) return new Response("not found", { status: 404 });
      if (request.method === "GET") {
        // A quiet stream is not an idle connection.
        self.timeout(request, 0);
        return events(token, grant);
      }
      if (request.method !== "POST") {
        return new Response("method not allowed", { status: 405, headers: { allow: "GET, POST" } });
      }
      self.timeout(request, 0);
      let message: unknown;
      try {
        message = await request.json();
      } catch {
        return Response.json(rpcFailure(null, RPC_ERRORS.parse, "the body is not JSON"), { status: 400 });
      }
      const response = await answerMessage(message, { store, chats, served: projects, grant, log });
      return response === undefined ? new Response(null, { status: 202 }) : Response.json(response);
    },
  });

  return {
    url: `http://${server.hostname}:${server.port}${MCP_PATH}`,
    async stop() {
      for (const stream of [...streams.values()]) stream.close();
      await server.stop(true);
    },
  };
}
