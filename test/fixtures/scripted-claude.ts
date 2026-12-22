/**
 * A `claude` program for tests that start one as a process, as a worker node's
 * daemon does. It speaks the SDK's stream-json, asks the test's model service
 * what to do next, and runs the tool calls it is told to after the SDK's hook,
 * and the person when the hook says ask, let them. No real claude and no model.
 *
 * Under its HOME, `.claude/model-url` names the model service,
 * `.claude/.credentials.json` is its sign-in (without it, it is signed out),
 * `.claude/permission-mode` the mode it reports, and `.claude/projects` holds
 * its sessions.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../../src/platform/support.ts";
import { assistant, result, systemInit } from "../agents/claude/fake-claude.ts";

/** The version it says it is. */
export const SCRIPTED_CLAUDE_VERSION = "2.1.355";

type Json = Record<string, unknown>;

const args = process.argv.slice(2);
if (import.meta.main && args.includes("--version")) {
  process.stdout.write(`${SCRIPTED_CLAUDE_VERSION} (Claude Code)\n`);
  process.exit(0);
}

function argument(name: string): string | undefined {
  const at = args.indexOf(name);
  if (at >= 0) return args[at + 1];
  return args.find((one) => one.startsWith(`${name}=`))?.slice(name.length + 1);
}

const TOOLS: Readonly<Record<string, { readonly name: string; readonly input: (given: Json) => Json }>> = {
  bash: { name: "Bash", input: (given) => given },
  read: { name: "Read", input: (given) => ({ file_path: given["path"] }) },
  write: { name: "Write", input: (given) => ({ file_path: given["path"], content: given["content"] }) },
  // pi's own question tool, as claude asks: a test names one for both.
  operad_ask: {
    name: "AskUserQuestion",
    input: (given) => ({ questions: (given["questions"] as { text: string }[]).map((one) => ({ question: one.text, options: [] })) }),
  },
};

async function main(): Promise<void> {
  const own = join(process.env.HOME ?? "", ".claude");
  const resume = argument("--resume");
  const session = resume ?? crypto.randomUUID();
  const project = join(own, "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
  const transcript = join(project, `${session}.jsonl`);
  const read = (name: string): string | undefined => (existsSync(join(own, name)) ? readFileSync(join(own, name), "utf8").trim() : undefined);

  const write = (value: Json): void => void process.stdout.write(`${JSON.stringify(value)}\n`);
  const pending = new Map<string, (response: Json) => void>();
  const hooks = new Map<string, string>();
  const later: string[] = [];
  let requests = 0;
  const request = (body: Json): Promise<Json> => {
    requests += 1;
    const id = `scripted-${requests}`;
    return new Promise((resolve) => {
      pending.set(id, resolve);
      write({ type: "control_request", request_id: id, request: body });
    });
  };
  const hook = async (event: string, id: string, tool: string, input: Json, more: Json): Promise<Json> => {
    const callback = hooks.get(event);
    if (callback === undefined) return {};
    const reply = await request({
      subtype: "hook_callback",
      callback_id: callback,
      tool_use_id: id,
      input: { hook_event_name: event, session_id: session, transcript_path: transcript, cwd: process.cwd(), tool_name: tool, tool_input: input, tool_use_id: id, ...more },
    });
    return isRecord(reply["response"]) && isRecord(reply["response"]["hookSpecificOutput"]) ? reply["response"]["hookSpecificOutput"] : {};
  };
  const keep = (message: Json): void => appendFileSync(transcript, `${JSON.stringify(message)}\n`);

  /** Runs one tool call if it may, and gives what the model is told. */
  const call = async (id: string, asked: string, given: Json): Promise<string> => {
    const row = TOOLS[asked];
    const tool = row?.name ?? asked;
    const input = row === undefined ? given : row.input(given);
    const before = await hook("PreToolUse", id, tool, input, {});
    if (before["permissionDecision"] === "deny") return String(before["permissionDecisionReason"]);
    if (before["permissionDecision"] === "ask") {
      const reply = await request({ subtype: "can_use_tool", tool_name: tool, tool_use_id: id, input });
      const answer = isRecord(reply["response"]) ? reply["response"] : {};
      if (answer["behavior"] !== "allow") return String(answer["message"]);
    }
    let output: string;
    if (tool === "Bash") {
      const child = Bun.spawn({ cmd: ["sh", "-c", String(input["command"])], stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      output = `${out}${err}`;
    } else if (tool === "Write") {
      writeFileSync(String(input["file_path"]), String(input["content"]));
      output = "written";
    } else {
      output = readFileSync(String(input["file_path"]), "utf8");
    }
    await hook("PostToolUse", id, tool, input, { tool_response: { stdout: output } });
    return output;
  };

  const turn = async (first: string): Promise<void> => {
    const model = argument("--model") ?? "claude-scripted";
    write({ ...systemInit(session, ["msg_lifecycle_v1"], read("permission-mode") ?? "auto"), model });
    if (resume !== undefined && !existsSync(transcript)) {
      write(result({ subtype: "error_during_execution", is_error: true, errors: [`No conversation found with session ID: ${resume}`] }, session));
      return;
    }
    if (read(".credentials.json") === undefined) {
      const words = "Not logged in · Please run /login";
      write({ ...assistant("signed-out", words, {}, session), error: "authentication_failed" });
      write(result({ is_error: true, result: words, total_cost_usd: 0, modelUsage: {} }, session));
      return;
    }
    mkdirSync(project, { recursive: true });
    keep({ role: "user", content: first });
    for (let step = 1; ; step += 1) {
      for (const content of later.splice(0)) keep({ role: "user", content });
      const messages = readFileSync(transcript, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Json);
      const response = await fetch(`${read("model-url") ?? ""}/chat/completions`, { method: "POST", body: JSON.stringify({ model, messages }) });
      const deltas = (await response.text())
        .split("\n")
        .flatMap((line) => (line.startsWith("data: {") ? [JSON.parse(line.slice(6)) as { choices: { delta: Json }[] }] : []))
        .map((chunk) => chunk.choices[0]?.delta ?? {});
      const words = deltas.map((delta) => (typeof delta["content"] === "string" ? delta["content"] : "")).join("");
      const calls = deltas.flatMap((delta) => (Array.isArray(delta["tool_calls"]) ? (delta["tool_calls"] as { id: string; function: { name: string; arguments: string } }[]) : []));
      // The same number again after a resume would be counted as the same message.
      write(assistant(`${process.pid}${step}`, words, {}, session));
      if (calls.length === 0) {
        keep({ role: "assistant", content: words });
        write(result({ result: words, modelUsage: { [model]: { contextWindow: 200_000 } } }, session));
        return;
      }
      for (const one of calls) {
        keep({ role: "assistant", tool_calls: [one] });
        keep({ role: "tool", content: await call(one.id, one.function.name, JSON.parse(one.function.arguments) as Json) });
      }
    }
  };

  let started = false;
  let held = "";
  const decoder = new TextDecoder();
  for await (const part of Bun.stdin.stream()) {
    held += decoder.decode(part, { stream: true });
    for (let end = held.indexOf("\n"); end >= 0; end = held.indexOf("\n")) {
      const line = held.slice(0, end).trim();
      held = held.slice(end + 1);
      if (line.length === 0) continue;
      const message = JSON.parse(line) as Json;
      if (message["type"] === "control_request" && isRecord(message["request"])) {
        const asked = message["request"];
        let response: Json = {};
        if (asked["subtype"] === "initialize") {
          for (const [event, matchers] of Object.entries(isRecord(asked["hooks"]) ? asked["hooks"] : {})) {
            const matcher: unknown = Array.isArray(matchers) ? matchers[0] : undefined;
            if (isRecord(matcher) && Array.isArray(matcher["hookCallbackIds"])) hooks.set(event, String(matcher["hookCallbackIds"][0]));
          }
          response = {
            commands: [],
            agents: [],
            output_style: "default",
            available_output_styles: [],
            models: [],
            account: { subscriptionType: "max" },
            claude_code_version: SCRIPTED_CLAUDE_VERSION,
            hooks_applied: true,
            hook_on_failure_supported: true,
          };
        }
        write({ type: "control_response", response: { subtype: "success", request_id: message["request_id"], response } });
      } else if (message["type"] === "control_response" && isRecord(message["response"])) {
        pending.get(String(message["response"]["request_id"]))?.(message["response"]);
      } else if (message["type"] === "user" && isRecord(message["message"])) {
        const given = message["message"]["content"];
        const content = typeof given === "string" ? given : JSON.stringify(given);
        if (!started) {
          started = true;
          void turn(content);
        } else {
          later.push(content);
          for (const state of ["queued", "started"]) {
            write({ type: "command_lifecycle", command_uuid: message["uuid"], state, uuid: crypto.randomUUID(), session_id: session });
          }
        }
      }
    }
  }
  process.exit(0);
}

if (import.meta.main) await main();
