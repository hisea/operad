/**
 * A worker node, reached by ssh from the server's machine (ADR 0002 D8).
 * Nothing of operad stays running on the node. Everything about ssh sits
 * behind `WorkerNodeSession`, so a test can use a fake node.
 *
 * Content goes by `git push` over the ssh connection the server opens: the
 * node never dials back, a later run sends only objects the node lacks, and a
 * commit that is not on any branch is pushed by its sha to that place's ref.
 */

import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runLine, type Clock } from "../platform/process-group.ts";
import { findGit, GIT_NOT_INSTALLED } from "../platform/git-program.ts";
import type { StepLogger } from "../platform/support.ts";
import { shellQuote } from "./commands.ts";
import { canonicalPath } from "./git.ts";
import type { WorkerNode } from "./worker-nodes.ts";

/** How long one push of content may take before it is killed. */
export const NODE_PUSH_TIMEOUT_MS = 10 * 60 * 1000;

/** ssh options: never ask, and notice a connection that has gone. */
export const SSH_OPTIONS: readonly string[] = [
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=10",
  "-o",
  "ServerAliveInterval=30",
  "-o",
  "ServerAliveCountMax=4",
];

/** The ssh command git uses, so a push never asks for a password. */
export function sshGitCommand(): string {
  return `ssh ${SSH_OPTIONS.join(" ")}`;
}

/** A stable folder name for one project on a worker node. */
export function nodeProjectKey(projectPath: string): string {
  return createHash("sha256").update(canonicalPath(projectPath)).digest("hex").slice(0, 16);
}

/** The bare repository, work tree and process-group file of one place. */
export function nodePlacePaths(
  node: WorkerNode,
  projectKey: string,
  place: number,
): { readonly bare: string; readonly tree: string; readonly pgid: string } {
  const root = node.folder.replace(/[\\/]+$/, "");
  const base = `${root}/${projectKey}`;
  return {
    bare: `${base}/repo.git`,
    tree: `${base}/place-${place}`,
    pgid: `${base}/place-${place}.pgid`,
  };
}

/** Whether the node answers, and whether its folder and bun are there. */
export type NodeProbe =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: "unreachable" | "folder" | "bun" };

export interface BringRequest {
  readonly projectKey: string;
  readonly place: number;
  /** The local git directory that holds `commit`. */
  readonly repository: string;
  readonly commit: string;
  readonly signal: AbortSignal;
}

export type BringResult =
  | { readonly ok: true; readonly tree: string }
  | {
      readonly ok: false;
      readonly kind: "unreachable" | "folder" | "bun" | "failed";
      readonly detail: string;
    };

export interface NodeRunRequest {
  readonly tree: string;
  readonly line: string;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly signal: AbortSignal;
  readonly onOutput: (text: string) => void;
}

export interface NodeRunResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  /** The connection ended before the command did. */
  readonly dropped: boolean;
  readonly spawnError?: string | undefined;
}

/**
 * What a check asks a worker node to do. `run` streams output and ends the
 * command's process group when `signal` aborts, when the server dies, or when
 * the connection drops.
 */
export interface WorkerNodeSession {
  probe(signal: AbortSignal): Promise<NodeProbe>;
  bring(request: BringRequest): Promise<BringResult>;
  run(request: NodeRunRequest): Promise<NodeRunResult>;
}

/** Opens a session for one worker node. A test replaces the whole host. */
export interface WorkerNodeHost {
  open(node: WorkerNode): WorkerNodeSession;
}

/**
 * Runs one shell line in a process group of its own, watched by the server's
 * pid. Output is streamed. Aborting `signal` ends the group, and so does the
 * server dying: the line's watcher kills the group when this process is gone.
 */
export async function runWatchedCommand(options: {
  readonly line: string;
  readonly cwd: string;
  readonly signal: AbortSignal;
  readonly onOutput: (text: string) => void;
  readonly clock?: Clock | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly timeoutMs?: number | undefined;
}): Promise<NodeRunResult> {
  const logger: StepLogger = {
    path: "",
    write: (text) => {
      options.onOutput(text);
      return Promise.resolve("");
    },
  };
  const outcome = await runLine({
    line: options.line,
    cwd: options.cwd,
    signal: options.signal,
    env: options.env,
    timeoutMs: options.timeoutMs,
    logger,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  const dropped = outcome.spawnError !== undefined || outcome.exitCode === 255;
  return {
    exitCode: outcome.exitCode,
    signal: outcome.signal,
    dropped,
    ...(outcome.spawnError === undefined ? {} : { spawnError: outcome.spawnError }),
  };
}

function sshLine(destination: string, scriptPath: string): string {
  const parts = ["ssh", ...SSH_OPTIONS, destination, "bash", "-s"];
  return `${parts.map((part) => shellQuote(part)).join(" ")} < ${shellQuote(scriptPath)}`;
}

async function withScript(
  script: string,
  run: (path: string) => Promise<NodeRunResult>,
): Promise<NodeRunResult> {
  const dir = await mkdtemp(join(tmpdir(), "operad-node-"));
  const path = join(dir, "script.sh");
  try {
    await writeFile(path, script, { mode: 0o600 });
    return await run(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Ends a place's leftover process group, then says whether the folder is there. */
export function placeResetScript(folder: string, bare: string, pgid: string): string {
  return `folder=${shellQuote(folder)}
bare=${shellQuote(bare)}
pgid=${shellQuote(pgid)}
if [ -f "$pgid" ]; then
  id=$(cat "$pgid" 2>/dev/null || true)
  if [ -n "\${id:-}" ] && kill -0 "$id" 2>/dev/null; then
    if kill -TERM -"$id" 2>/dev/null || kill -TERM "$id" 2>/dev/null; then
      sleep 1
      kill -KILL -"$id" 2>/dev/null || kill -KILL "$id" 2>/dev/null || true
    fi
  fi
  rm -f "$pgid"
fi
if [ ! -d "$folder" ]; then
  echo missing-folder
  exit 1
fi
mkdir -p "$(dirname "$bare")" || { echo missing-folder; exit 1; }
if [ ! -d "$bare" ]; then
  git init -q --bare "$bare" || { echo failed; exit 1; }
fi
echo ready
`;
}

/** Checks the commit out in the place's work tree and removes anything else. */
export function placeCheckoutScript(bare: string, tree: string, sha: string): string {
  return `bare=${shellQuote(bare)}
tree=${shellQuote(tree)}
sha=${shellQuote(sha)}
if [ ! -e "$tree/.git" ]; then
  mkdir -p "$(dirname "$tree")" || { echo failed; exit 1; }
  git -C "$bare" worktree add -q --detach "$tree" "$sha" || { echo failed; exit 1; }
else
  git -C "$tree" checkout -q --detach --force "$sha" || { echo failed; exit 1; }
fi
git -C "$tree" clean -q -ffdx || true
echo ready
`;
}

/** The command a place runs, with a watcher that ends its group if the connection goes. */
export function placeRunScript(options: {
  readonly tree: string;
  readonly pgid: string;
  readonly bun?: string | undefined;
  readonly line: string;
  readonly env?: Readonly<Record<string, string>> | undefined;
}): string {
  const exports = Object.entries(options.env ?? {})
    .filter(([name]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    .map(([name, value]) => `export ${name}=${shellQuote(value)}`)
    .join("\n");
  const pathLine =
    options.bun === undefined
      ? ""
      : `export PATH="$(dirname ${shellQuote(options.bun)}):$PATH"\n`;
  return `tree=${shellQuote(options.tree)}
pgid=${shellQuote(options.pgid)}
parent=$PPID
(
  trap '' HUP TERM INT
  while kill -0 "$parent" 2>/dev/null; do sleep 1; done
  id=$(cat "$pgid" 2>/dev/null || true)
  if [ -n "\${id:-}" ] && kill -0 "$id" 2>/dev/null; then
    if kill -TERM -"$id" 2>/dev/null || kill -TERM "$id" 2>/dev/null; then
      sleep 1
      kill -KILL -"$id" 2>/dev/null || true
    fi
  fi
  rm -f "$pgid"
) >/dev/null 2>&1 &
watch=$!
shutdown() {
  trap '' HUP TERM INT
  id=$(cat "$pgid" 2>/dev/null || true)
  if [ -n "\${id:-}" ] && kill -0 "$id" 2>/dev/null; then
    if kill -TERM -"$id" 2>/dev/null || kill -TERM "$id" 2>/dev/null; then
      sleep 1
      kill -KILL -"$id" 2>/dev/null || true
    fi
  fi
  kill -KILL "$watch" 2>/dev/null || true
  exit 143
}
trap shutdown HUP TERM INT
trap 'rm -f "$pgid"; kill -KILL "$watch" 2>/dev/null || true' EXIT
cd "$tree" || { echo missing-folder; exit 1; }
${pathLine}${exports}
set -m
bash -c ${shellQuote(options.line)} &
child=$!
set +m
printf '%s\\n' "$child" > "$pgid"
wait "$child"
status=$?
trap - HUP TERM INT
kill -KILL "$watch" 2>/dev/null || true
exit "$status"
`;
}

function probeScript(folder: string, bun: string | undefined): string {
  const bunCheck =
    bun === undefined
      ? `if ! command -v bun >/dev/null 2>&1; then echo missing-bun; exit 1; fi`
      : `if [ ! -x ${shellQuote(bun)} ]; then echo missing-bun; exit 1; fi`;
  return `if [ ! -d ${shellQuote(folder)} ]; then echo missing-folder; exit 1; fi
${bunCheck}
echo ok
`;
}

function classifyProbe(text: string, result: NodeRunResult): NodeProbe {
  if (text.includes("missing-folder")) return { ok: false, kind: "folder" };
  if (text.includes("missing-bun")) return { ok: false, kind: "bun" };
  if (result.dropped || result.exitCode !== 0 || !text.includes("ok")) {
    return { ok: false, kind: "unreachable" };
  }
  return { ok: true };
}

class SshSession implements WorkerNodeSession {
  constructor(private readonly node: WorkerNode, private readonly runCommand: typeof runWatchedCommand) {}

  async probe(signal: AbortSignal): Promise<NodeProbe> {
    let text = "";
    const result = await withScript(probeScript(this.node.folder, this.node.bun), (path) =>
      this.runCommand({
        line: sshLine(this.node.ssh, path),
        cwd: tmpdir(),
        signal,
        onOutput: (chunk) => {
          text += chunk;
        },
      }),
    );
    return classifyProbe(text, result);
  }

  async bring(request: BringRequest): Promise<BringResult> {
    const paths = nodePlacePaths(this.node, request.projectKey, request.place);
    let setup = "";
    const prepared = await withScript(
      placeResetScript(this.node.folder, paths.bare, paths.pgid),
      (path) =>
        this.runCommand({
          line: sshLine(this.node.ssh, path),
          cwd: tmpdir(),
          signal: request.signal,
          onOutput: (chunk) => {
            setup += chunk;
          },
        }),
    );
    if (request.signal.aborted) return { ok: false, kind: "failed", detail: "cancelled" };
    if (setup.includes("missing-folder")) return { ok: false, kind: "folder", detail: setup.trim() };
    if (prepared.dropped || prepared.exitCode !== 0) {
      return {
        ok: false,
        kind: prepared.dropped ? "unreachable" : "failed",
        detail: setup.trim() || prepared.spawnError || "the worker node did not prepare the tree",
      };
    }
    let pushOutput = "";
    const gitProgram = findGit();
    if (gitProgram === undefined) return { ok: false, kind: "failed", detail: GIT_NOT_INSTALLED };
    const pushed = await this.runCommand({
      line: [gitProgram, "-c", "core.fsmonitor=false", "push", "--quiet", `${this.node.ssh}:${paths.bare}`, `+${request.commit}:refs/operad/place-${request.place}`].map(shellQuote).join(" "),
      cwd: request.repository,
      env: { GIT_SSH_COMMAND: sshGitCommand(), GIT_TERMINAL_PROMPT: "0" },
      timeoutMs: NODE_PUSH_TIMEOUT_MS,
      signal: request.signal,
      onOutput: (chunk) => { pushOutput += chunk; },
    });
    if (request.signal.aborted) return { ok: false, kind: "failed", detail: "cancelled" };
    if (pushed.exitCode !== 0 || pushed.dropped) {
      return { ok: false, kind: "failed", detail: pushOutput.trim() || pushed.spawnError || "push failed" };
    }
    let checkout = "";
    const checked = await withScript(
      placeCheckoutScript(paths.bare, paths.tree, request.commit),
      (path) =>
        this.runCommand({
          line: sshLine(this.node.ssh, path),
          cwd: tmpdir(),
          signal: request.signal,
          onOutput: (chunk) => {
            checkout += chunk;
          },
        }),
    );
    if (request.signal.aborted) return { ok: false, kind: "failed", detail: "cancelled" };
    if (checked.dropped) return { ok: false, kind: "unreachable", detail: checkout.trim() };
    if (checked.exitCode !== 0 || !checkout.includes("ready")) {
      return { ok: false, kind: "failed", detail: checkout.trim() || "checkout failed" };
    }
    return { ok: true, tree: paths.tree };
  }

  async run(request: NodeRunRequest): Promise<NodeRunResult> {
    return withScript(
      placeRunScript({
        tree: request.tree,
        pgid: pgidOfTree(request.tree),
        ...(this.node.bun === undefined ? {} : { bun: this.node.bun }),
        line: request.line,
        ...(request.env === undefined ? {} : { env: request.env }),
      }),
      (path) =>
        this.runCommand({
          line: sshLine(this.node.ssh, path),
          cwd: tmpdir(),
          signal: request.signal,
          onOutput: request.onOutput,
        }),
    );
  }
}

/**
 * The pgid file sits beside the work tree. `bring` and `run` must agree, so
 * the session derives it from the tree path the bring step returned.
 */
export function pgidOfTree(tree: string): string {
  return `${tree}.pgid`;
}

/** The ssh host: one session per worker node, using the person's own keys. */
export function sshNodeHost(runCommand: typeof runWatchedCommand = runWatchedCommand): WorkerNodeHost {
  return {
    open(node) {
      return new SshSession(node, runCommand);
    },
  };
}
