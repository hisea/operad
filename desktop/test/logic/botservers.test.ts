import { describe, expect, test } from "bun:test";
import { OperadApiError, type Bot, type BotOptions, type BotUpdate, type McpServer } from "../../src/api/operad-api";
import { BotSettingsForm } from "../../src/logic/botform";
import { addBody, canAdd, commandLine, commandServer, commandWords, removedBody, secretNames, switchedBody } from "../../src/logic/botservers";

const FILES: McpServer = { name: "files", command: "npx", args: ["-y", "@scope/files@1.2.3"], envNames: ["API_KEY"] };
const NOTES: McpServer = { name: "notes", command: "uvx", args: ["notes-server==0.4.1"], envNames: [], off: true };

describe("a command line", () => {
  test("is parted at spaces; quotes keep a space in a word, a backslash takes the next character, and an empty quote is a word", () => {
    expect(commandWords("  npx  -y pkg@1.2.3 ")).toEqual(["npx", "-y", "pkg@1.2.3"]);
    expect(commandWords(`node "/a folder/server.js" 'it''s' a\\ b ""`)).toEqual(["node", "/a folder/server.js", "its", "a b", ""]);
    expect(commandWords(`echo "say \\"hi\\""`)).toEqual(["echo", 'say "hi"']);
  });

  test("the values before the program are its secrets, the first other word the program, the rest its arguments", () => {
    expect(commandServer("API_KEY=abc123456 OTHER='a b c d e f' npx -y pkg@1.2.3 --root=/x")).toEqual({
      command: "npx",
      args: ["-y", "pkg@1.2.3", "--root=/x"],
      env: { API_KEY: "abc123456", OTHER: "a b c d e f" },
    });
    expect(commandServer("node server.js")).toEqual({ command: "node", args: ["server.js"], env: {} });
  });

  test("adding sends it as one server under the name typed, after the ones the bot has", () => {
    expect(addBody(" files ", "API_KEY=abc123456 npx -y @scope/files@1.2.3")).toEqual({
      addServersText: JSON.stringify({ mcpServers: { files: { command: "npx", args: ["-y", "@scope/files@1.2.3"], env: { API_KEY: "abc123456" } } } }),
    });
    expect(addBody("x", "node")).toEqual({ addServersText: JSON.stringify({ mcpServers: { x: { command: "node" } } }) });
  });

  test("pasted JSON is sent as it is, and needs no name; a command line needs one", () => {
    const pasted = ` {"mcpServers": {"files": {"command": "npx"}}} `;
    expect(addBody("ignored", pasted)).toEqual({ addServersText: pasted.trim() });
    expect(canAdd("", pasted)).toBe(true);
    expect(canAdd("", "npx -y a@1.0.0")).toBe(false);
    expect(canAdd("files", "  ")).toBe(false);
    expect(canAdd("files", "npx -y a@1.0.0")).toBe(true);
  });
});

describe("the list", () => {
  test("a row shows the command line and only the names of the secrets", () => {
    expect(commandLine(FILES)).toBe("npx -y @scope/files@1.2.3");
    expect(commandLine({ ...FILES, args: ["/a folder", "it's", ""] })).toBe(`npx '/a folder' 'it'\\''s' ''`);
    expect(secretNames({ ...FILES, envNames: ["API_KEY", "OTHER"] })).toBe("API_KEY  OTHER");
  });

  test("turning one off or on sends the whole list, each secret by its name only, the others as they are", () => {
    expect(switchedBody([FILES, NOTES], "files", false)).toEqual({
      servers: [
        { name: "files", command: "npx", args: ["-y", "@scope/files@1.2.3"], env: [{ name: "API_KEY" }], off: true },
        { name: "notes", command: "uvx", args: ["notes-server==0.4.1"], off: true },
      ],
    });
    expect(switchedBody([FILES, NOTES], "notes", true)).toEqual({
      servers: [
        { name: "files", command: "npx", args: ["-y", "@scope/files@1.2.3"], env: [{ name: "API_KEY" }] },
        { name: "notes", command: "uvx", args: ["notes-server==0.4.1"] },
      ],
    });
  });

  test("removing one sends the list without it", () => {
    expect(removedBody([FILES, NOTES], "files")).toEqual({ servers: [{ name: "notes", command: "uvx", args: ["notes-server==0.4.1"], off: true }] });
  });
});

const OPTIONS: BotOptions = {
  agents: [{ name: "claude", access: ["plan", "edits", "full"], efforts: [], skills: true, models: [], typed: true }],
  folder: "/Users/p/.operad/bots",
  skills: [],
};
const BOT: Bot = { id: "research", name: "Research", agent: "claude", chat: "chat-research", folder: "/Users/p/.operad/bots/research", skillPaths: [], mcpServers: [FILES, NOTES] };

/** A promise a test settles by hand. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** The server's list after a change: a whole list, or the pasted servers after it; a secret keeps only its name. */
function serversAfter(held: readonly McpServer[], body: BotUpdate): readonly McpServer[] {
  const named = (name: string, entry: { command: string; args?: string[]; env?: Record<string, string> }): McpServer => ({
    name,
    command: entry.command,
    args: entry.args ?? [],
    envNames: Object.keys(entry.env ?? {}),
  });
  if (body.addServersText !== undefined) {
    const parsed = JSON.parse(body.addServersText) as { mcpServers: Record<string, { command: string; args?: string[]; env?: Record<string, string> }> };
    return [...held, ...Object.entries(parsed.mcpServers).map(([name, entry]) => named(name, entry))];
  }
  return (body.servers ?? []).map((server) => ({
    name: server.name,
    command: server.command,
    args: server.args ?? [],
    envNames: (server.env ?? []).map((item) => item.name),
    ...(server.off === true ? { off: true } : {}),
  }));
}

function settings(answer?: (body: BotUpdate) => Promise<Bot> | undefined) {
  const sent: BotUpdate[] = [];
  let held = BOT;
  const form = new BotSettingsForm(
    {
      readBot: () => Promise.resolve(held),
      readBotOptions: () => Promise.resolve(OPTIONS),
      changeBot: (_id, body) => {
        sent.push(body);
        const given = answer?.(body);
        if (given !== undefined) return given;
        held = { ...held, mcpServers: [...serversAfter(held.mcpServers ?? [], body)] };
        return Promise.resolve(held);
      },
      deleteBot: () => Promise.resolve(held),
      startReview: () => Promise.resolve({ started: true }),
      startDreaming: () => Promise.resolve({ started: true }),
    },
    "research",
    () => undefined,
    () => undefined,
  );
  return { form, sent, held: () => held };
}

describe("the tool servers of a bot's settings", () => {
  test("a switch shows at once, and two quick changes each go from the list the server answered with", async () => {
    const first = deferred<Bot>();
    let asked = 0;
    let held = BOT;
    const { form, sent } = settings((body) => {
      asked += 1;
      held = { ...held, mcpServers: [...serversAfter(held.mcpServers ?? [], body)] };
      if (asked === 1) {
        const answer = held;
        void Promise.resolve().then(() => first.resolve(answer));
        return first.promise;
      }
      return Promise.resolve(held);
    });
    await form.load();
    form.switchServer("files", false);
    form.switchServer("notes", true);
    expect(form.servers().map((server) => server.off === true)).toEqual([true, false]);
    await form.idle();
    expect(sent).toHaveLength(2);
    // The second change keeps files off: it is made from the answer to the first.
    expect(sent[1]?.servers?.map((server) => [server.name, server.off === true])).toEqual([
      ["files", true],
      ["notes", false],
    ]);
    expect(form.servers().map((server) => server.off === true)).toEqual([true, false]);
  });

  test("Remove takes the row away at once and sends the list without it", async () => {
    const { form, sent } = settings();
    await form.load();
    form.removeServer("files");
    expect(form.servers().map((server) => server.name)).toEqual(["notes"]);
    await form.idle();
    expect(sent).toEqual([{ servers: [{ name: "notes", command: "uvx", args: ["notes-server==0.4.1"], off: true }] }]);
    expect(form.bot?.mcpServers?.map((server) => server.name)).toEqual(["notes"]);
  });

  test("a refused change puts the row back as the server holds it, and the reason stands under the servers", async () => {
    const { form } = settings(() => Promise.reject(new OperadApiError(409, 'server "files": API_KEY has no value kept; give one', "mcpServers")));
    await form.load();
    form.switchServer("files", false);
    expect(form.servers()[0]?.off).toBe(true);
    await form.idle();
    expect(form.servers()[0]?.off).toBeUndefined();
    expect(form.problems.fields.servers).toBe('server "files": API_KEY has no value kept; give one');
    expect(form.problems.form).toBeUndefined();
    // The reason goes at the next change of the servers.
    form.removeServer("notes");
    expect(form.problems.fields.servers).toBeUndefined();
  });

  test("adding says whether the server took it, so the field closes only when it did", async () => {
    let refuse = true;
    const { form, sent } = settings(() => (refuse ? Promise.reject(new OperadApiError(409, '"x@latest" is not a fixed version', "mcpServers")) : undefined));
    await form.load();
    expect(await form.addServers("x", "npx x@latest")).toBe(false);
    expect(form.problems.fields.servers).toBe('"x@latest" is not a fixed version');
    refuse = false;
    expect(await form.addServers("x", "npx x@1.0.0")).toBe(true);
    expect(form.problems.fields.servers).toBeUndefined();
    expect(form.servers().map((server) => server.name)).toEqual(["files", "notes", "x"]);
    expect(sent.at(-1)).toEqual({ addServersText: JSON.stringify({ mcpServers: { x: { command: "npx", args: ["x@1.0.0"] } } }) });
  });
});
