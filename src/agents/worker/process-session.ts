/**
 * Runs a claude or pi worker in a child process of its own. The child keeps
 * the worker's old line protocol; this side turns its lines into AgentEvents,
 * answers its questions and grants, forwards mid-run messages, and stops its
 * process group with SIGTERM, a grace period and SIGKILL. A descendant that
 * left the group is named from the table read before the signal, then killed
 * with the group.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "../../platform/support.ts";
import {
  BUN_SCRIPT_FLAGS,
  ControlReader,
  DRAIN_GRACE_MS,
  KILL_GRACE_MS,
  WINDOWS_NO_JOB_NOTICE,
  endStatus,
  killProcessGroup,
  killWindowsTree,
  readProcessTable,
  realJobKernel,
  signalRows,
  stopTargets,
  type ProcessRow,
  startWindowsHarness,
  type JobKernel,
} from "../../platform/index.ts";
import type { AskQuestion, AskQuestionAnswer, OutwardWrite } from "../access/index.ts";
import { createLocalSession, type LocalSession } from "./local.ts";
import { workerEnvironment } from "./environment.ts";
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
  /** The session folder; the extension child changes to it before the agent starts. */
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly useGrant?: ((waitId: string) => Promise<boolean>) | undefined;
  /** Test seam: replaces the bun child entry program. */
  readonly workerProgram?: WorkerProcessProgram | undefined;
  /** Test seam: the platform whose worker start and stop path is used. */
  readonly platform?: NodeJS.Platform | undefined;
  /** Test seam: the job kernel a Windows worker uses. */
  readonly jobKernel?: JobKernel | undefined;
  /** Test seam: the Windows launcher program. */
  readonly launcherPath?: string | undefined;
  /** Receives a Windows launcher warning when its job cannot be made. */
  readonly warn?: ((message: string) => void) | undefined;
}

function childScriptOf(agent: WorkerAgentName): string {
  return agent === "claude"
    ? fileURLToPath(new URL("../claude/child.ts", import.meta.url))
    : fileURLToPath(new URL("../pi/child.ts", import.meta.url));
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

const SENTINEL = [
  "parent=$1",
  "shift",
  '( while kill -0 "$parent" 2>/dev/null && kill -0 $$ 2>/dev/null; do sleep 1; done; kill -KILL -$$ ) >/dev/null 2>&1 &',
  'exec "$@"',
].join("\n");

export function createWorkerProcessSession(options: WorkerProcessOptions): LocalSession {
  let resolveExited: () => void = () => undefined;
  const exited = new Promise<void>((resolve) => {
    resolveExited = resolve;
  });
  return createLocalSession({
    ...(options.useGrant === undefined ? {} : { useGrant: options.useGrant }),
    onStop: () => exited,
    run: async (io, cancel): Promise<number> => {
      if (cancel.aborted) {
        resolveExited();
        return 143;
      }
      const safeDir = mkdtempSync(join(tmpdir(), "operad-agent-"));
      const format = options.workerProgram;
      const command = format?.command ?? process.execPath;
      const programArgs =
        format !== undefined
          ? [...format.args, options.cwd]
          : [...BUN_SCRIPT_FLAGS, childScriptOf(options.agent), options.cwd];
      const env = workerEnvironment(options.env, options.input);
      const platform = options.platform ?? process.platform;
      const windows = platform === "win32";
      const warn = options.warn ?? ((message: string): void => console.error(message));
      let kernel: JobKernel | undefined = options.jobKernel;
      const getKernel = (): JobKernel => (kernel ??= realJobKernel());
      const errorPath = join(safeDir, "stderr");
      let child: ChildProcess;
      try {
        if (windows) {
          const started = startWindowsHarness({
            program: command,
            args: programArgs,
            errorPath,
            cwd: safeDir,
            env,
            kernel: options.jobKernel,
            launcherPath: options.launcherPath,
            warn,
          });
          child = started.child;
        } else {
          child = spawn(
            "sh",
            ["-c", SENTINEL, "operad-agent", String(process.pid), command, ...programArgs],
            {
              cwd: safeDir,
              env,
              detached: true,
              stdio: ["pipe", "pipe", "pipe"],
            },
          );
        }
      } catch (error) {
        rmSync(safeDir, { recursive: true, force: true });
        resolveExited();
        throw error;
      }
      const pid = child.pid;
      const write = (text: string): void => {
        const stdin = child.stdin;
        if (stdin === null || stdin.destroyed || stdin.writableEnded) return;
        stdin.write(text);
      };
      if (child.stdin !== null) child.stdin.on("error", () => undefined);
      let stderrTail = "";
      if (!windows && child.stderr !== null) {
        child.stderr.on("data", (chunk: Buffer) => {
          stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4096);
        });
      }

      let buffer = "";
      let resultSeen = false;
      const handleLine = (line: string): void => {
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
          void (async () => {
            const used = io.useGrant === undefined ? false : await io.useGrant(waitId);
            write(`${JSON.stringify({ type: "grant_ack", id, used })}\n`);
          })();
          return;
        }
        if (type === "ask_call") {
          const id = parsed["id"];
          if (typeof id !== "number") return;
          const call = callQuestionOf(parsed);
          const ask = io.ask;
          void (async () => {
            const answer: CallAnswer =
              call === undefined || ask === undefined
                ? { decision: "deny", reason: "the host cannot ask" }
                : await ask(call);
            write(`${JSON.stringify({ type: "ask_ack", id, ...answer })}\n`);
          })();
          return;
        }
        if (type === "ask_form") {
          const id = parsed["id"];
          if (typeof id !== "number") return;
          const questions = parsed["questions"];
          const sessionValue = parsed["session"];
          const askForm = io.askForm;
          const form: FormQuestionRequest | undefined =
            Array.isArray(questions) && askForm !== undefined
              ? {
                  questions: questions as readonly AskQuestion[],
                  session: typeof sessionValue === "string" ? sessionValue : null,
                }
              : undefined;
          void (async () => {
            const answer: FormAnswer =
              form === undefined || askForm === undefined
                ? { decision: "rejected" }
                : await askForm(form);
            write(`${JSON.stringify({ type: "ask_form_ack", id, ...answer })}\n`);
          })();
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
            handleLine(line);
          }
        }
        buffer += decoder.decode();
        if (buffer.length > 0) handleLine(buffer);
      })();
      stdoutDone.catch(() => undefined);

      const killGroup = (signal: NodeJS.Signals): void => {
        if (windows) {
          if (pid !== undefined) killWindowsTree(getKernel(), pid, signal);
          if (signal === "SIGKILL") {
            try {
              child.kill("SIGKILL");
            } catch {
              // Already gone.
            }
          }
          return;
        }
        if (pid !== undefined) {
          const killed = killProcessGroup(pid, signal);
          if (!killed) {
            try {
              child.kill(signal);
            } catch {
              // Already gone.
            }
          }
        } else {
          try {
            child.kill(signal);
          } catch {
            // Never started.
          }
        }
      };

      let settled = false;
      let stopTimer: ReturnType<typeof setTimeout> | undefined;
      // Descendants read before any signal. A session leader the worker started
      // is not in the worker's group; once the worker ends, its parent is init
      // and a later table cannot find it.
      let remembered: readonly ProcessRow[] = [];
      let failureMessage: string | undefined;
      let resolveRun: (code: number) => void = () => undefined;
      const runDone = new Promise<number>((resolve) => {
        resolveRun = resolve;
      });
      let control: ControlReader | undefined;
      const settle = (exit: { readonly code: number | null; readonly signal: string | null }, spawnError?: string): void => {
        if (settled) return;
        settled = true;
        if (stopTimer !== undefined) clearTimeout(stopTimer);
        // Remove the watcher and any group children left when the worker ended.
        if (windows) {
          if (pid !== undefined) killWindowsTree(getKernel(), pid, "SIGKILL");
          try {
            child.kill("SIGKILL");
          } catch {
            // Already gone.
          }
        } else if (pid !== undefined) {
          signalRows(remembered, "SIGKILL");
          killProcessGroup(pid, "SIGKILL");
        }
        control?.destroy();
        void (async () => {
          if (windows && existsSync(errorPath)) {
            try {
              stderrTail = `${stderrTail}${readFileSync(errorPath, "utf8")}`.slice(-4096);
            } catch {
              // No readable error file.
            }
          }
          await Promise.race([
            stdoutDone,
            new Promise<void>((resolve) => setTimeout(resolve, DRAIN_GRACE_MS)),
          ]);
          rmSync(safeDir, { recursive: true, force: true });
          resolveExited();
          if (spawnError !== undefined) {
            failureMessage = `the agent process could not start: ${spawnError}`;
            resolveRun(-1);
            return;
          }
          if (!cancel.aborted && !resultSeen) {
            const tail = stderrTail.trim();
            const how =
              exit.signal !== null
                ? `was killed by ${exit.signal}`
                : `ended without a result (exit code ${exit.code ?? 0})`;
            failureMessage = `the agent process ${how}${tail.length > 0 ? `: ${tail}` : ""}`;
            resolveRun(-1);
            return;
          }
          resolveRun(exit.code ?? 0);
        })();
      };

      child.once("exit", (code, signal) => settle({ code, signal }));
      child.once("error", (error) => {
        stderrTail = `${stderrTail}${error.message}`.slice(-4096);
        settle({ code: null, signal: null }, error.message);
      });
      if (windows && child.stderr !== null) {
        const reader = new ControlReader(child.stderr);
        control = reader;
        void (async () => {
          for (;;) {
            const line = await reader.next();
            if (line === null) break;
            if (line === "fallback") {
              warn(WINDOWS_NO_JOB_NOTICE);
              continue;
            }
            const status = endStatus(line);
            if (status !== undefined) {
              settle({ code: status, signal: null });
              return;
            }
          }
        })();
      }

      const onCancel = (): void => {
        write(`${JSON.stringify({ type: "stop" })}\n`);
        if (windows) {
          stopTimer = setTimeout(() => {
            stopTimer = undefined;
            if (settled) return;
            killGroup("SIGKILL");
          }, KILL_GRACE_MS);
          return;
        }
        void (async () => {
          let before: readonly ProcessRow[] = [];
          if (pid !== undefined) {
            try {
              before = await readProcessTable();
            } catch {
              before = [];
            }
            remembered = stopTargets(before, before, pid);
          }
          if (settled) {
            signalRows(remembered, "SIGKILL");
            return;
          }
          killGroup("SIGTERM");
          stopTimer = setTimeout(() => {
            stopTimer = undefined;
            if (settled) return;
            void (async () => {
              let after: readonly ProcessRow[] = [];
              if (pid !== undefined) {
                try {
                  after = await readProcessTable();
                } catch {
                  after = [];
                }
                signalRows(stopTargets(before, after, pid), "SIGKILL");
              }
              if (!settled) killGroup("SIGKILL");
            })();
          }, KILL_GRACE_MS);
        })();
      };
      cancel.addEventListener("abort", onCancel, { once: true });

      // The first line is the input object; later stdin lines are host replies.
      write(`${JSON.stringify(options.input)}\n`);
      io.onMessage?.((text) => {
        write(`${JSON.stringify({ type: "message", text })}\n`);
      });

      const code = await runDone;
      cancel.removeEventListener("abort", onCancel);
      if (code === -1) throw new Error(failureMessage ?? "the agent process ended without a result");
      return code;
    },
  });
}
