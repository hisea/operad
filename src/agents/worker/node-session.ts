/**
 * Runs an agent's worker on a worker node (ADR 0002 D8) and exposes it as an
 * AgentSession, like `process-session.ts` does for a child of this process:
 * the same line protocol, over the node's connection.
 *
 * The result is held until the node says every process of the run has ended,
 * and what the agent did is on this machine, so whoever reads the session's
 * end finds nothing of it still running there and its work here.
 */

import { homedir } from "node:os";
import type { AccessProfile } from "../access/index.ts";
import type { AgentNode, AgentStartRequest, NodeAgentName } from "../adapter.ts";
import { mcpServersOf } from "../runtime/mcp.ts";
import { nodeSessionId, readNodeSessionId } from "../session-place.ts";
import { readChildLines } from "./child-lines.ts";
import { createLocalSession, createRefusedSession, type LocalSession } from "./local.ts";

export interface NodeSessionOptions {
  readonly agent: NodeAgentName;
  readonly node: AgentNode;
  /** The worker's input without the paths of this machine. */
  readonly input: Readonly<Record<string, unknown>>;
  /** The stored id of the session to go on with. */
  readonly resume?: string | undefined;
  readonly useGrant?: ((waitId: string) => Promise<boolean>) | undefined;
}

const PATH_LISTS = ["denyPaths", "askPaths", "readPaths"] as const;

/**
 * The profile as another machine reads it: a path under this machine's home
 * folder names the same place under the node's, and the file a chat keeps its
 * live level in is this machine's alone.
 */
export function accessForNode(profile: AccessProfile, home: string = homedir()): AccessProfile {
  const { levelFile: _levelFile, ...rest } = profile;
  const there = (path: string): string =>
    path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
  const lists = Object.fromEntries(
    PATH_LISTS.flatMap((name) => {
      const list = profile[name];
      return list === undefined ? [] : [[name, list.map(there)]];
    }),
  );
  return { ...rest, ...lists };
}

/** Why a request cannot go to a worker node: skills and tool servers stay on the server's machine. */
export function nodeRefusal(request: AgentStartRequest, node: AgentNode): string | undefined {
  return (request.skills ?? []).length > 0 || mcpServersOf(request).length > 0
    ? `an agent on worker node "${node.name}" takes no skills and no tool servers`
    : undefined;
}

export function createNodeSession(options: NodeSessionOptions): LocalSession {
  const { node } = options;
  const earlier = options.resume === undefined ? undefined : readNodeSessionId(options.resume);
  if (options.resume !== undefined && earlier?.node !== node.name) {
    return createRefusedSession(`the session is not on worker node "${node.name}"`, options.resume);
  }
  let settled: () => void = () => undefined;
  const over = new Promise<void>((resolve) => {
    settled = resolve;
  });
  return createLocalSession({
    ...(options.useGrant === undefined ? {} : { useGrant: options.useGrant }),
    onStop: () => over,
    run: async (io, cancel) => {
      try {
        // The session's id is the node's: it is stored with the node's name.
        const placed = (line: Record<string, unknown>): Record<string, unknown> => {
          const id = line["sessionId"];
          return typeof id === "string" ? { ...line, sessionId: nodeSessionId(node.name, id) } : line;
        };
        let result: Record<string, unknown> | undefined;
        let send: (line: string) => void = () => undefined;
        const lines = readChildLines(
          io,
          (line) => send(line),
          (line) => {
            if (line["type"] === "result") result = placed(line);
            else io.line(placed(line));
          },
        );
        const run = node.run({
          agent: options.agent,
          input: options.input,
          ...(earlier === undefined ? {} : { resume: earlier.id }),
          signal: cancel,
          onOutput: (text) => lines.take(text),
        });
        send = run.send;
        io.onMessage?.((text) => lines.send(text));
        const end = await run.ended;
        lines.end();
        // A node can lose the run after its result came: what the agent did is still in its tree there, so it
        // comes back whatever the result, and one that says done counts only once that work is here.
        if (!end.lost || result !== undefined) {
          const failure = cancel.aborted ? undefined : await node.bringBack?.(cancel);
          // A stopped agent's work comes back too, as a stopped local agent leaves it in the tree.
          if (cancel.aborted) await node.bringBack?.(undefined);
          else if (failure !== undefined && result?.["result"] === "done") {
            io.line({ type: "result", result: "failed", message: failure.message, ...(failure.retryable ? { retryable: true } : {}) });
            return 1;
          }
        }
        if (result !== undefined) {
          const { signInCommand, message, ...rest } = result;
          // The command signs the node in, not this machine: the words say where to run it.
          io.line(
            typeof signInCommand === "string" && signInCommand.length > 0
              ? { ...rest, message: `${typeof message === "string" ? message : `${options.agent} is not signed in`} (on worker node "${node.name}", run: ${signInCommand})` }
              : result,
          );
          return end.exitCode ?? 0;
        }
        if (cancel.aborted) return 143;
        const how = `the agent process on worker node "${node.name}" ended without a result${end.exitCode === null ? "" : ` (exit code ${end.exitCode})`}`;
        io.line({
          type: "result",
          result: "failed",
          message: end.lost && end.problem !== undefined ? end.problem : `${how}${end.problem === undefined ? "" : `: ${end.problem}`}`,
          // The agent's session is on the node's disk: trying again goes on with it once the node is back.
          ...(end.lost ? { retryable: true } : {}),
        });
        return 1;
      } finally {
        settled();
      }
    },
  });
}
