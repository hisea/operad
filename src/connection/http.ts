/**
 * Serves the fixed HTTP resources: finds the operation of `api.json` a request
 * names, refuses it without a client token, checks its query and body against
 * the description's schemas, and answers with the operation's handler.
 */

import { BotError, BotNotFoundError } from "../bots/index.ts";
import { ChatError, ChatInputError, ChatNotFoundError } from "../chats/index.ts";
import { messageOf } from "../platform/support.ts";
import { TaskError, TaskNotFoundError } from "../tasks/errors.ts";
import {
  API,
  bodySchema,
  matchRoute,
  parameterOf,
  routesOf,
  schemaProblem,
  successOf,
  type ApiDescription,
  type Route,
} from "./api.ts";
import { HANDLERS, HttpRefusal, terminalsFor, type ResourcesOptions } from "./resources.ts";
import { chatEventStream, type OpenStream } from "./stream.ts";
import { terminalEventStream } from "./terminals.ts";
import { markClientTokenUsed, verifyClientToken } from "./tokens.ts";

/** The operation served as a stream rather than by a handler. */
export const STREAM_OPERATION = "chatEvents";

/** A terminal's output, also served as a stream (`terminals.ts`). */
export const TERMINAL_STREAM_OPERATION = "terminalEvents";

export function bearer(request: Request): string | undefined {
  const header = request.headers.get("authorization");
  return header === null ? undefined : /^Bearer +(\S+)$/i.exec(header)?.[1];
}

function refusal(status: number, message: string, headers: Record<string, string> = {}): Response {
  return Response.json({ message }, { status, headers: { "cache-control": "no-store", ...headers } });
}

/** The status of an error from a module, and whether a person may read its message. */
function statusOf(error: unknown): number | undefined {
  if (error instanceof HttpRefusal) return error.status;
  if (error instanceof TaskNotFoundError || error instanceof ChatNotFoundError || error instanceof BotNotFoundError) {
    return 404;
  }
  if (error instanceof ChatInputError) return 400;
  if (error instanceof TaskError || error instanceof ChatError || error instanceof BotError) return 409;
  if (error instanceof Error && error.name === "ProjectSettingsError") return 409;
  return undefined;
}

export interface ResourceServer {
  /** Answers one request that is not for MCP. */
  /** `local`: the request came straight from this machine (`isLocalRequest`). */
  answer(request: Request, keepOpen: () => void, local?: boolean): Promise<Response>;
  /** Ends every open stream. */
  closeStreams(): void;
}

export function resourceServer(options: ResourcesOptions, api: ApiDescription = API): ResourceServer {
  const routes: readonly Route[] = routesOf(api);
  const streams = new Set<OpenStream>();

  const answer = async (request: Request, keepOpen: () => void, local = false): Promise<Response> => {
    const token = bearer(request);
    const grant = token === undefined ? undefined : verifyClientToken(options.store, token);
    if (token === undefined || grant === undefined) {
      return refusal(401, "this request has no valid token", {
        "www-authenticate": "Bearer",
      });
    }
    markClientTokenUsed(options.store, grant.client, options.now ?? Date.now);
    const url = new URL(request.url);
    const match = matchRoute(routes, request.method, url.pathname);
    if (match.kind === "none") return refusal(404, "there is nothing at this address");
    if (match.kind === "method") {
      return refusal(405, "this address does not take that method", { allow: match.allow.join(", ") });
    }
    const { route, params } = match;
    const operation = route.operation;
    try {
      for (const raw of operation.parameters ?? []) {
        const parameter = parameterOf(api, raw);
        if (parameter.in !== "query") continue;
        const value = url.searchParams.get(parameter.name);
        if (value === null) continue;
        const problem = schemaProblem(api, parameter.schema, value, parameter.name);
        if (problem !== undefined) throw new HttpRefusal(400, problem);
      }
      let body: unknown;
      const expected = bodySchema(operation);
      if (expected !== undefined) {
        const text = await request.text();
        if (text.trim().length === 0) {
          if (expected.required) throw new HttpRefusal(400, "the request needs a body");
          body = {};
        } else {
          try {
            body = JSON.parse(text);
          } catch {
            throw new HttpRefusal(400, "the body is not JSON");
          }
        }
        const problem = schemaProblem(api, expected.schema, body);
        if (problem !== undefined) throw new HttpRefusal(400, problem);
      }
      if (operation.operationId === STREAM_OPERATION) {
        const chat = params.chat ?? "";
        // A quiet stream is not an idle connection.
        keepOpen();
        return chatEventStream(options, {
          chat,
          lastEventId: request.headers.get("last-event-id"),
          authorised: () => verifyClientToken(options.store, token) !== undefined,
          track: (stream) => {
            streams.add(stream);
            return () => streams.delete(stream);
          },
        });
      }
      if (operation.operationId === TERMINAL_STREAM_OPERATION) {
        const terminals = terminalsFor({ local }, options);
        // A quiet terminal is not an idle connection.
        keepOpen();
        return terminalEventStream({
          terminals,
          id: params.terminal ?? "",
          clock: options.clock,
          heartbeatMs: options.heartbeatMs,
          limitBytes: options.streamLimitBytes,
          track: (stream) => {
            streams.add(stream);
            return () => streams.delete(stream);
          },
        });
      }
      const handler = HANDLERS[operation.operationId];
      if (handler === undefined) throw new Error(`no handler for ${operation.operationId}`);
      // An action may wait for an agent to take a message.
      keepOpen();
      const result = await handler({ params, query: url.searchParams, body, request, local }, options);
      return Response.json(result, {
        status: successOf(api, operation).status,
        headers: { "cache-control": "no-store" },
      });
    } catch (error) {
      const status = statusOf(error);
      if (status !== undefined) return refusal(status, messageOf(error));
      options.log(`${operation.operationId} failed: ${messageOf(error)}`);
      return refusal(500, "the request failed");
    }
  };

  return {
    answer,
    closeStreams() {
      for (const stream of [...streams]) stream.close();
    },
  };
}
