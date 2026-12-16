/**
 * Runs a claude or pi worker in a child process of its own. The child keeps
 * the worker's old line protocol; this side turns its lines into AgentEvents,
 * answers its questions and grants, forwards mid-run messages, and kills its
 * process group when the session is stopped.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isRecord } from "../../platform/support.ts";
import { killProcessGroup } from "../../platform/index.ts";
import type { AskQuestion, AskQuestionAnswer, OutwardWrite } from "../access/index.ts";
import { createLocalSession, type LocalSession } from "./local.ts";
import type {
  CallAnswer,
  CallQuestion,
  FormAnswer,
  FormQuestionRequest,
  WorkerIo,
} from "./io.ts";

export type WorkerAgentName = "claude" | "pi";

export interface WorkerProcessProgram {
  readonly command: string;
  readonly args: readonly string[];
}

export interface WorkerProcessOptions {
  readonly agent: WorkerAgentName;
  readonly input: unknown;
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly useGrant?: ((waitId: string) => Promise<boolean>) | undefined;
  /** Test seam: replaces the bun child entry program. */
  readonly workerProgram?: WorkerProcessProgram | undefined;
}

function childScriptOf(agent: WorkerAgentName): string {
  return agent === "claude"
    ? fileURLToPath(new URL("../claude/child.ts", import.meta.url))
    : fileURLToPath(new URL("../pi/child.ts", import.meta.url));
}

function processEnv(extra: Readonly<Record<string, string | undefined>> | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [name, value] of Object.entries(extra ?? {})) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}

function callQuestionOf(record: Record<string, unknown>): CallQuestion | undefined {
  const kind = record["kind"];
  const value = record["value"];
  if ((kind !== "command" && kind !== "path") || typeof value !== "string") return undefined;
  const tool = record["tool"];
  const shown = record["shown"];
  const session = record["session"];
  const outward = record["outward"];
  return {
    kind,
    value,
    ...(typeof tool === "string" ? { tool } : {}),
    ...(typeof shown === "string" ? { shown } : {}),
    ...(typeof session === "string" || session === null ? { session } : {}),
    ...(isRecord(outward) ? { outward: outward as unknown as OutwardWrite } : {}),
  };
}

export function createWorkerProcessSession(options: WorkerProcessOptions): LocalSession {
  let resolveExited: () => void = () => undefined;
  const exited = new Promise<void>((resolve) => {
    resolveExited = resolve;
  });
  const session = createLocalSession({
    ...(options.useGrant === undefined ? {} : { useGrant: options.useGrant }),
    onStop: () => exited,
    run: async (io, cancel): Promise<number> => {
      if (cancel.aborted) return 143;
      const script = options.workerProgram;
      const command = script?.command ?? process.execPath;
      const args = script?.args ?? [childScriptOf(options.agent)];
      let child: ChildProcess;
      try {
        child = spawn(command, [...args], {
          cwd: options.cwd,
          env: processEnv(options.env),
          detached: process.platform !== "win32",
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (error) {
        resolveExited();
        throw error;
      }
      const pid = child.pid;
      child.once("error", (error) => {
        resolveExited();
        void error;
      });
      let stderrTail = "";
      const write = (text: string): void => {
        const stdin = child.stdin;
        if (stdin === null || stdin.destroyed || stdin.writableEnded) return;
        stdin.write(text);
      };
      if (child.stdin !== null) child.stdin.on("error", () => undefined);
      if (child.stderr !== null) {
        child.stderr.on("data", (chunk: Buffer) => {
          stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4096);
        });
      }

      let buffer = "";
      let resultSeen = false;
      const handleLine = async (line: string): Promise<void> => {
        if (line.trim().length === 0) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          return;
        }
        if (!isRecord(parsed)) return;
        const type = parsed["type"];
        if (type === "grant_use") {
          const id = parsed["id"];
          const waitId = parsed["waitId"];
          if (typeof id !== "number" || typeof waitId !== "string") return;
          const used = io.useGrant === undefined ? false : await io.useGrant(waitId);
          write(`${JSON.stringify({ type: "grant_ack", id, used })}\n`);
          return;
        }
        if (type === "ask_call") {
          const id = parsed["id"];
          if (typeof id !== "number") return;
          const call = callQuestionOf(parsed);
          const answer: CallAnswer =
            call === undefined || io.ask === undefined
              ? { decision: "deny", reason: "the host cannot ask" }
              : await io.ask(call);
          write(`${JSON.stringify({ type: "ask_ack", id, ...answer })}\n`);
          return;
        }
        if (type === "ask_form") {
          const id = parsed["id"];
          if (typeof id !== "number") return;
          const questions = parsed["questions"];
          const sessionValue = parsed["session"];
          const form: FormQuestionRequest | undefined =
            Array.isArray(questions) && io.askForm !== undefined
              ? {
                  questions: questions as readonly AskQuestion[],
                  session: typeof sessionValue === "string" ? sessionValue : null,
                }
              : undefined;
          const askForm = io.askForm;
          const answer: FormAnswer =
            form === undefined || askForm === undefined
              ? { decision: "rejected" }
              : await askForm(form);
          write(`${JSON.stringify({ type: "ask_form_ack", id, ...answer })}\n`);
          return;
        }
        if (type === "ask_resolved") return;
        if (type === "result") resultSeen = true;
        io.line(parsed);
      };

      const stdoutDone = (async (): Promise<void> => {
        if (child.stdout === null) return;
        const decoder = new TextDecoder();
        for await (const chunk of child.stdout) {
          buffer += decoder.decode(chunk as Uint8Array, { stream: true });
          for (;;) {
            const newline = buffer.indexOf("\n");
            if (newline === -1) break;
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            await handleLine(line);
          }
        }
        buffer += decoder.decode();
        if (buffer.length > 0) await handleLine(buffer);
      })();
      stdoutDone.catch(() => undefined);

      const onCancel = (): void => {
        write(`${JSON.stringify({ type: "stop" })}\n`);
        if (pid !== undefined) {
          const killed = killProcessGroup(pid, "SIGKILL");
          if (!killed) {
            try {
              child.kill("SIGKILL");
            } catch {
              // Already gone.
            }
          }
        } else {
          try {
            child.kill("SIGKILL");
          } catch {
            // Never started.
          }
        }
        resolveExited();
      };
      cancel.addEventListener("abort", onCancel, { once: true });

      // The first line is the input object; later stdin lines are host replies.
      write(`${JSON.stringify(options.input)}\n`);
      io.onMessage?.((text) => {
        write(`${JSON.stringify({ type: "message", text })}\n`);
      });

      const exit = await new Promise<{ readonly code: number | null; readonly signal: string | null }>(
        (resolve) => {
          child.once("exit", (code, signal) => resolve({ code, signal }));
          child.once("error", () => resolve({ code: null, signal: null }));
        },
      );
      cancel.removeEventListener("abort", onCancel);
      await Promise.race([stdoutDone, new Promise<void>((resolve) => setTimeout(resolve, 250))]);
      resolveExited();
      if (!cancel.aborted && !resultSeen) {
        const tail = stderrTail.trim();
        const how =
          exit.signal !== null
            ? `was killed by ${exit.signal}`
            : `ended without a result (exit code ${exit.code ?? 0})`;
        throw new Error(`the agent process ${how}${tail.length > 0 ? `: ${tail}` : ""}`);
      }
      return exit.code ?? 0;
    },
  });
  void exited;
  return session;
}
