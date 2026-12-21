// The tool servers of a bot's settings: the list, turning one off and on, removing one, and adding one by a command line
// or by pasting the `mcpServers` JSON. Plain logic; app/botform.tsx draws it. The server checks every server (its name,
// a fixed version, a command on this computer) and says why one is refused: nothing here judges a server.
//
// A secret is a value given in the command line (`API_KEY=… npx …`) or in the pasted JSON. It is sent once, when the
// server is added, and never shown again: a server as the list holds it has only the names of its secrets, and every
// change sends each name without a value, so the value kept stays.
import type { BotUpdate, McpServer, McpServerInput } from "../api/operad-api";

/** The words of a command line: spaces part them, quotes keep spaces in one, and a backslash takes the next character as it is. */
export function commandWords(line: string): readonly string[] {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: "'" | '"' | undefined;
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at] ?? "";
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      else if (char === "\\" && quote === '"' && at + 1 < line.length) word += line[(at += 1)] ?? "";
      else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (char === "\\" && at + 1 < line.length) {
      word += line[(at += 1)] ?? "";
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (started) words.push(word);
  return words;
}

/** A command line as a server: the values before the program (`NAME=value`) are its secrets, the first other word the program, the rest its arguments. */
export interface CommandServer {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

const ENV_WORD = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;

export function commandServer(line: string): CommandServer {
  const words = [...commandWords(line)];
  const env: Record<string, string> = {};
  while (words.length > 0) {
    const found = ENV_WORD.exec(words[0] ?? "");
    if (found === null) break;
    env[found[1] ?? ""] = found[2] ?? "";
    words.shift();
  }
  return { command: words[0] ?? "", args: words.slice(1), env };
}

/** Whether what was typed is pasted JSON rather than a command line: it starts with "{". */
export function isPasted(text: string): boolean {
  return text.trimStart().startsWith("{");
}

/** The add field can be sent: a pasted text, or a command line with a name. */
export function canAdd(name: string, text: string): boolean {
  if (text.trim() === "") return false;
  return isPasted(text) || name.trim() !== "";
}

/**
 * What adding sends: the pasted JSON as it is, or the command line as the same JSON with one server under the name typed.
 * Either is added after the servers the bot has.
 */
export function addBody(name: string, text: string): BotUpdate {
  if (isPasted(text)) return { addServersText: text.trim() };
  const server = commandServer(text);
  const entry = {
    command: server.command,
    ...(server.args.length === 0 ? {} : { args: [...server.args] }),
    ...(Object.keys(server.env).length === 0 ? {} : { env: { ...server.env } }),
  };
  return { addServersText: JSON.stringify({ mcpServers: { [name.trim()]: entry } }) };
}

/** A server of the list as it is sent back: its secrets by name only, so the values kept stay. */
export function inputOf(server: McpServer): McpServerInput {
  return {
    name: server.name,
    command: server.command,
    args: [...server.args],
    ...(server.envNames.length === 0 ? {} : { env: server.envNames.map((name) => ({ name })) }),
    ...(server.off === true ? { off: true } : {}),
  };
}

/** The whole list with one server turned on or off. */
export function switchedBody(servers: readonly McpServer[], name: string, on: boolean): BotUpdate {
  return {
    servers: servers.map((server) => {
      if (server.name !== name) return inputOf(server);
      return inputOf({ ...server, off: !on });
    }),
  };
}

/** The whole list without one server: its secrets go with it. */
export function removedBody(servers: readonly McpServer[], name: string): BotUpdate {
  return { servers: servers.filter((server) => server.name !== name).map(inputOf) };
}

/** A word of a command line as it is shown: quoted when it has a space, a quote or nothing in it. */
function shownWord(word: string): string {
  return word === "" || /[\s'"\\]/.test(word) ? `'${word.replace(/'/g, "'\\''")}'` : word;
}

/** The command line a row shows: the program and its arguments, no secret. */
export function commandLine(server: McpServer): string {
  return [server.command, ...server.args].map(shownWord).join(" ");
}

/** The line of a row's secrets: only their names. */
export function secretNames(server: McpServer): string {
  return server.envNames.join("  ");
}
