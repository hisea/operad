/**
 * Serves the fixed HTTP resources: finds the operation of `api.json` a request
 * names, refuses it without a client token, checks its query and body against
 * the description's schemas, and answers with the operation's handler.
 */

import { BotError, BotFieldError, BotNotFoundError } from "../bots/index.ts";
import { ChatError, ChatInputError, ChatNotFoundError, ChatUploadLimitError } from "../chats/index.ts";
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
import { HANDLERS, HttpRefusal, readBytes, terminalsFor, type ResourcesOptions } from "./resources.ts";
import { agentWatchStream, changeEventStream, chatEventStream, type OpenStream } from "./stream.ts";
import { isTailnetRequest } from "./tailnet/mark.ts";
import { TERMINAL_BODY_BYTES, terminalEventStream } from "./terminals.ts";
import {
  CLIENT_TOKEN_OBJECT_TYPE,
  CLIENT_TOKEN_REVOKED_CAUSE,
  markClientTokenUsed,
  verifyClientToken,
} from "./tokens.ts";

/** The operation served as a stream rather than by a handler. */
export const STREAM_OPERATION = "chatEvents";

/** The stream of changes in what the lists show, also served as a stream (`stream.ts`). */
export const CHANGE_STREAM_OPERATION = "changeEvents";

// The stream the settings agents page holds while it is visible (`stream.ts`).
export const AGENT_WATCH_STREAM_OPERATION = "watchAgentStatus";

/** A terminal's output, also served as a stream (`terminals.ts`). */
export const TERMINAL_STREAM_OPERATION = "terminalEvents";

/** The terminal operations: from this machine only, with a small body. */
export const TERMINAL_OPERATIONS: ReadonlySet<string> = new Set([
  "listTerminals",
  "startTerminal",
  "terminalInput",
  "resizeTerminal",
  "closeTerminal",
  TERMINAL_STREAM_OPERATION,
]);

/**
 * A request's body as text, refused with 413 once it is larger than `limit`
 * bytes: by its Content-Length before anything is read, else as soon as what
 * was read passes the limit.
 */
export async function readBody(request: Request, limit?: number): Promise<string> {
  if (limit === undefined) return await request.text();
  return new TextDecoder().decode(await readBytes(request, limit));
}

export function bearer(request: Request): string | undefined {
  const header = request.headers.get("authorization");
  return header === null ? undefined : /^Bearer +(\S+)$/i.exec(header)?.[1];
}

function refusal(
  status: number,
  message: string,
  headers: Record<string, string> = {},
  field?: string,
): Response {
  return Response.json(
    { message, ...(field === undefined ? {} : { field }) },
    { status, headers: { "cache-control": "no-store", ...headers } },
  );
}

/** The status of an error from a module, and whether a person may read its message. */
function statusOf(error: unknown): number | undefined {
  if (error instanceof HttpRefusal) return error.status;
  if (error instanceof TaskNotFoundError || error instanceof ChatNotFoundError || error instanceof BotNotFoundError) {
    return 404;
  }
  if (error instanceof ChatInputError) return 400;
  if (error instanceof ChatUploadLimitError) return 413;
  if (error instanceof TaskError || error instanceof ChatError || error instanceof BotError) return 409;
  if (error instanceof Error && error.name === "ProjectSettingsError") return 409;
  return undefined;
}

export interface ResourceServer {
  /** Answers one request that is not for MCP; `local`: it came straight from this machine (`isLocalRequest`). */
  answer(request: Request, keepOpen: () => void, local?: boolean): Promise<Response>;
  /** Ends every open stream. */
  closeStreams(): void;
}

export function resourceServer(options: ResourcesOptions, api: ApiDescription = API): ResourceServer {
  const routes: readonly Route[] = routesOf(api);
  const streams = new Set<OpenStream>();
  // Revoking an app's token hangs up the terminals it started.
  const terminals = options.terminals;
  const stopRevokes =
    terminals === undefined
      ? undefined
      : options.store.watch((fact) => {
          if (fact.object?.type === CLIENT_TOKEN_OBJECT_TYPE && fact.cause === CLIENT_TOKEN_REVOKED_CAUSE) {
            void terminals.closeRevoked();
          }
        });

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
    const authorised = (): boolean => verifyClientToken(options.store, token) !== undefined;
    const viaTailnet = isTailnetRequest(request);
    const terminal = TERMINAL_OPERATIONS.has(operation.operationId);
    try {
      // Refused before anything of the request is read.
      if (terminal) terminalsFor({ local }, options);
      for (const raw of operation.parameters ?? []) {
        const parameter = parameterOf(api, raw);
        if (parameter.in !== "query") continue;
        // A repeated parameter is an array of strings: each given value is checked against its items.
        const each = parameter.schema.type === "array" && parameter.schema.items !== undefined ? parameter.schema.items : parameter.schema;
        // A parameter the description requires is named when it is missing, before any body is read.
        if (parameter.required === true && !url.searchParams.has(parameter.name)) {
          throw new HttpRefusal(400, `the request needs "${parameter.name}"`, parameter.name);
        }
        for (const value of url.searchParams.getAll(parameter.name)) {
          const problem = schemaProblem(api, each, value, parameter.name);
          if (problem !== undefined) throw new HttpRefusal(400, problem, parameter.name);
        }
      }
      let body: unknown;
      const expected = bodySchema(operation);
      if (expected !== undefined) {
        const text = await readBody(request, terminal ? TERMINAL_BODY_BYTES : undefined);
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
        if (problem !== undefined) {
          // A problem with a property names it first (`"access" must ...`) or after "needs".
          const field = /^"([A-Za-z]+)"/.exec(problem)?.[1] ?? /needs "([A-Za-z]+)"/.exec(problem)?.[1];
          throw new HttpRefusal(400, problem, field);
        }
      }
      if (operation.operationId === STREAM_OPERATION) {
        const chat = params.chat ?? "";
        // A quiet stream is not an idle connection.
        keepOpen();
        return chatEventStream(options, {
          chat,
          lastEventId: request.headers.get("last-event-id"),
          waiting: url.searchParams.get("include") === "waiting",
          authorised,
          track: (stream) => {
            streams.add(stream);
            return () => streams.delete(stream);
          },
        });
      }
      if (operation.operationId === CHANGE_STREAM_OPERATION) {
        // A quiet stream is not an idle connection.
        keepOpen();
        return changeEventStream(options, {
          lastEventId: request.headers.get("last-event-id"),
          authorised,
          track: (stream) => {
            streams.add(stream);
            return () => streams.delete(stream);
          },
        });
      }
      if (operation.operationId === AGENT_WATCH_STREAM_OPERATION) {
        // A quiet stream is not an idle connection.
        keepOpen();
        return agentWatchStream(options, {
          lastEventId: null,
          authorised,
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
          store: options.store,
          authorised,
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
      const result = await handler(
        {
          params,
          query: url.searchParams,
          body,
          request,
          local,
          viaTailnet,
          starter: { client: grant.client, authorised },
        },
        options,
      );
      // A handler that serves a file answers with the whole response.
      if (result instanceof Response) return result;
      return Response.json(result, {
        status: successOf(api, operation).status,
        headers: { "cache-control": "no-store" },
      });
    } catch (error) {
      const status = statusOf(error);
      if (status !== undefined) {
        const field = error instanceof BotFieldError || error instanceof HttpRefusal ? error.field : undefined;
        return refusal(status, messageOf(error), {}, field);
      }
      options.log(`${operation.operationId} failed: ${messageOf(error)}`);
      return refusal(500, "the request failed");
    }
  };

  return {
    answer,
    closeStreams() {
      stopRevokes?.();
      for (const stream of [...streams]) stream.close();
    },
  };
}
