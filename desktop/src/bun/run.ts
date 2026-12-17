/** What one command gave back. */
export interface RunResult {
  /** The exit code, or null when it did not start or the timeout killed it. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** What a command is run with. */
export interface RunOptions {
  /** The folder the command runs in. */
  readonly cwd?: string;
  readonly env?: Record<string, string | undefined>;
  /** Written to standard input as UTF-8; absent leaves it closed. */
  readonly input?: string;
  readonly timeoutMs?: number;
}

/** Runs one command without a shell; a slow one is killed. Tests pass a fake. */
export type Runner = (cmd: readonly string[], options?: RunOptions) => Promise<RunResult>;

export const run: Runner = async (cmd, options = {}) => {
  let child: ReturnType<typeof Bun.spawn>;
  try {
    child = Bun.spawn({
      cmd: [...cmd],
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: options.env }),
      stdin: options.input === undefined ? "ignore" : new TextEncoder().encode(options.input),
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch {
    return { code: null, stdout: "", stderr: "" };
  }
  const timer =
    options.timeoutMs === undefined ? undefined : setTimeout(() => child.kill("SIGKILL"), options.timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      typeof child.stdout === "number" || child.stdout === undefined ? "" : new Response(child.stdout).text(),
      typeof child.stderr === "number" || child.stderr === undefined ? "" : new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};
