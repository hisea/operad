/**
 * Looks at an MCP server once: starts it, asks for its tools and ends it. The
 * process runs through the platform's process group, so it and everything it
 * started end when the look is over, however it ended. What a server printed is
 * never shown whole: a reason is one short line with every secret value cut out.
 */

import { maskStoredText } from "../chats/items.ts";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolPinOf, type ToolPin } from "../bots/index.ts";
import { runLine, type Clock } from "../platform/index.ts";
import { isRecord } from "../platform/support.ts";
import { shellQuote } from "../projects/commands.ts";

/** What to start: the program, its arguments, and the environment values it is given. */
export interface ProbeSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /** Where it starts. */
  readonly cwd: string;
}

export type ProbeResult =
  | { readonly ok: true; readonly tools: readonly ToolPin[] }
  | { readonly ok: false; readonly reason: string; readonly detail?: string | undefined };

/** Looks at one server. */
export type McpProbe = (spec: ProbeSpec) => Promise<ProbeResult>;

/** How long a server gets to start and list its tools; a package runner may fetch the package first. */
export const PROBE_TIMEOUT_MS = 120_000;

export interface RealProbeOptions {
  readonly timeoutMs?: number | undefined;
  readonly clock?: Clock | undefined;
}

/** A line of a reason with each secret value replaced and cut short. */
export function scrubbed(text: string, secrets: readonly string[]): string {
  let line = text.split("\n")[0] ?? "";
  line = maskStoredText(line, secrets, {});
  return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}

/** The probe that starts the real program. */
export function realProbe(options: RealProbeOptions = {}): McpProbe {
  const child = join(import.meta.dir, "mcp-probe-child.ts");
  return async (spec) => {
    const secrets = Object.values(spec.env);
    const folder = await mkdtemp(join(tmpdir(), "operad-mcp-"));
    const out = join(folder, "tools.json");
    try {
      const outcome = await runLine({
        line: `${shellQuote(process.execPath)} ${shellQuote(child)}`,
        cwd: spec.cwd,
        env: { OPERAD_MCP_PROBE: JSON.stringify({ command: spec.command, args: spec.args, env: spec.env, out }) },
        signal: new AbortController().signal,
        timeoutMs: options.timeoutMs ?? PROBE_TIMEOUT_MS,
        ...(options.clock === undefined ? {} : { clock: options.clock }),
      });
      if (outcome.timedOut) return { ok: false, reason: "it did not list its tools in time" };
      if (outcome.spawnError !== undefined) return { ok: false, reason: "it could not be started" };
      let raw: unknown;
      try {
        raw = JSON.parse(await readFile(out, "utf8"));
      } catch {
        return { ok: false, reason: "it could not be looked at" };
      }
      if (!isRecord(raw)) return { ok: false, reason: "it could not be looked at" };
      if (raw["ok"] !== true) {
        const detail = typeof raw["detail"] === "string" && raw["detail"].length > 0 ? scrubbed(raw["detail"], secrets) : undefined;
        return {
          ok: false,
          reason: scrubbed(typeof raw["reason"] === "string" ? raw["reason"] : "it did not start", secrets),
          ...(detail === undefined ? {} : { detail }),
        };
      }
      const tools: ToolPin[] = [];
      for (const item of Array.isArray(raw["tools"]) ? raw["tools"] : []) {
        const pin = toolPinOf(item);
        if (pin !== undefined) tools.push(pin);
      }
      return { ok: true, tools };
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  };
}
