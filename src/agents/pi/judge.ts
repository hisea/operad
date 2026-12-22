/** The access profile's verdict on one call of pi: a plain function of the call and the profile. */

import { judgeMcpTool, match, type AccessProfile, type ToolCall, type Verdict } from "../access/index.ts";

/**
 * The fields the access matcher reads for pi's own tools. A tool it cannot
 * place is refused while a rule is set: an extension's tool would otherwise
 * run a command or touch a path the profile never saw.
 */
const TOOL_FIELDS: Readonly<Record<string, { readonly field: "command" | "path"; readonly required: boolean }>> = {
  bash: { field: "command", required: true },
  read: { field: "path", required: true },
  write: { field: "path", required: true },
  edit: { field: "path", required: true },
  grep: { field: "path", required: false },
  find: { field: "path", required: false },
  ls: { field: "path", required: false },
};

/** What a verdict depends on beside the call. */
export interface JudgeOptions {
  readonly cwd: string;
  /** Operad's own tools by the names they take in pi; the profile leaves them alone. */
  readonly ownTools: ReadonlySet<string>;
  /** The tools of the MCP server named `operad`. */
  readonly ownMcpTools: readonly string[];
  /** Whether the person's own pi settings are on, and with them their extensions. */
  readonly ownSettings: boolean;
}

/** The verdict on one call and the call it was given on: a grant is looked up for that call, not for the raw name. */
export interface Judged {
  readonly verdict: Verdict;
  readonly call: ToolCall;
}

function hasProfileRules(profile: AccessProfile): boolean {
  return (
    [profile.denyPaths, profile.denyCommands, profile.askCommands, profile.askPaths].some(
      (rules) => (rules ?? []).length > 0,
    ) ||
    profile.readOnly === true ||
    (profile.level !== undefined && profile.level !== "full")
  );
}

/** The verdict on a call of a tool that is pi's own, or an extension's. */
function judgeOwn(profile: AccessProfile, call: ToolCall, ownSettings: boolean): Verdict {
  // Only the person's own settings bring an extension, whose tool cannot be placed.
  const strict = ownSettings && hasProfileRules(profile);
  const row = TOOL_FIELDS[call.tool];
  if (row === undefined) {
    if (!strict) return { allow: true };
    return {
      allow: false,
      reason: `tool "${call.tool}" is not one the access profile can check; it is refused while the profile has rules`,
    };
  }
  const value = row.field === "command" ? call.input["command"] : (call.input["path"] ?? call.input["file_path"]);
  if (strict && row.required && (typeof value !== "string" || value.length === 0)) {
    return {
      allow: false,
      reason: `tool "${call.tool}" has no ${row.field}; it is refused while the profile has rules`,
    };
  }
  return match(profile, call);
}

/** Judges one call pi is about to make. */
export function judgeCall(
  profile: AccessProfile,
  tool: string,
  input: Readonly<Record<string, unknown>>,
  options: JudgeOptions,
): Judged {
  const call: ToolCall = { tool, input, cwd: options.cwd };
  if (options.ownTools.has(tool)) return { verdict: { allow: true }, call };
  // An MCP tool is read and judged by the function claude uses too.
  const mcp = judgeMcpTool(profile, tool, options.ownMcpTools, options.cwd);
  switch (mcp.kind) {
    case "allow":
      return { verdict: { allow: true }, call };
    case "refuse":
      return { verdict: { allow: false, reason: mcp.reason }, call };
    case "judged":
      return { verdict: mcp.verdict, call: mcp.call };
    case "not-mcp":
      return { verdict: judgeOwn(profile, call, options.ownSettings), call };
  }
}
