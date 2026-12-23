/**
 * The PATH of a started server. A service's PATH is written once, so a program
 * installed later in a usual folder has to be found by everything that looks:
 * the status, the model list and the session.
 */

import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { operadClient, readEvents, type ChangeEvent, type ChatEvent } from "../../desktop/src/api/operad-api.ts";
import { main } from "../../src/cli/main.ts";
import { storePath } from "../../src/cli/home.ts";
import { createClientToken } from "../../src/connection/index.ts";
import { writeServeStopRequest } from "../../src/platform/serve-presence.ts";
import { openStore } from "../../src/store/index.ts";
import { result, systemInit } from "../agents/claude/fake-claude.ts";
import { injectableListen } from "../injectable-listener.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

/** A `claude` that is logged in, names one model and answers one turn, noting each turn it was given. */
function scriptedClaude(turns: string): string {
  return `#!${process.execPath}
import { appendFileSync } from "node:fs";
if (process.argv[2] === "auth") process.exit(0);
const write = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
for await (const line of console) {
  if (line.trim() === "") continue;
  const message = JSON.parse(line);
  if (message.type === "control_request") {
    const response = {
      commands: [], agents: [], output_style: "default", available_output_styles: [], account: {},
      models: [{ value: "scripted-model", displayName: "Scripted" }],
    };
    write({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
  } else if (message.type === "user") {
    appendFileSync(${JSON.stringify(turns)}, "turn\\n");
    write(${JSON.stringify(systemInit())});
    write(${JSON.stringify(result())});
  }
}
`;
}

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test("a claude installed after a server with a short PATH started is found by the status, the model list and a session", async () => {
  const root = await tempRoot();
  const home = join(root, "home");
  const userHome = join(root, "user");
  const bin = join(userHome, ".local", "bin");
  const turns = join(root, "turns");
  // The short PATH holds the shell alone, so that no `claude` of this machine can stand before the scripted one.
  const shortPath = join(root, "short-path");
  mkdirSync(shortPath);
  symlinkSync("/bin/sh", join(shortPath, "sh"));
  mkdirSync(home, { recursive: true });
  mkdirSync(userHome, { recursive: true });
  // Claude alone, so that no other program of this machine is asked anything.
  writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { claude: {} } }));

  const before = { PATH: process.env.PATH, HOME: process.env.HOME, config: process.env.CLAUDE_CONFIG_DIR };
  process.env.PATH = shortPath;
  process.env.HOME = userHome;
  delete process.env.CLAUDE_CONFIG_DIR;

  const serving = Promise.withResolvers<string>();
  const errors: string[] = [];
  const done = main(["serve"], process.env, {
    home,
    port: 0,
    folders: [bin],
    listen: injectableListen().listen,
    io: {
      write: () => undefined,
      error: (text) => {
        errors.push(text);
        const url = /^serving on (\S+)\/mcp/.exec(text)?.[1];
        if (url !== undefined) serving.resolve(url);
      },
    },
  });
  const abort = new AbortController();
  try {
    const url = await Promise.race([serving.promise, done.then(() => Promise.reject(new Error(errors.join(""))))]);
    expect(existsSync(bin)).toBe(false);
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "claude"), scriptedClaude(turns));
    chmodSync(join(bin, "claude"), 0o755);

    const store = openStore({ path: storePath(home) });
    const { token } = createClientToken(store, { client: "test" });
    store.close();
    const api = operadClient({ baseUrl: url, token });

    const changes = readEvents<ChangeEvent>(await api.changeEvents(undefined, abort.signal));
    let status = (await api.readAgentSettings()).agents[0];
    while (status?.state !== "logged-in") {
      expect(status?.installed).toBe(true);
      await changes.next();
      status = (await api.readAgentSettings()).agents[0];
    }

    // A client that reads before the program has answered is told by the stream when the list is there.
    const modelsNow = async (): Promise<readonly string[]> => (await api.readBotOptions()).agents.find((agent) => agent.name === "claude")?.models ?? [];
    let models = await modelsNow();
    expect(models).toEqual([]);
    while (!models.includes("scripted-model")) {
      const next = await changes.next();
      if (next.done === true) throw new Error("the change stream ended");
      if (next.value.data.type === "agents") models = await modelsNow();
    }

    const bot = await api.makeBot({ name: "helper", agent: "claude" });
    const chat = readEvents<ChatEvent>(await api.chatEvents(bot.chat, undefined, undefined, abort.signal));
    await api.sendMessage(bot.chat, { text: "hello" });
    let reply = "";
    while (!reply.includes("the answer")) {
      const next = await chat.next();
      if (next.done === true) throw new Error("the chat's stream ended");
      const { data } = next.value;
      if (data.type === "message" && data.message.failed !== true) reply = data.message.text;
    }
    expect(readFileSync(turns, "utf8")).toContain("turn");
  } finally {
    abort.abort();
    writeServeStopRequest(home, [process.pid]);
    await done;
    restore("PATH", before.PATH);
    restore("HOME", before.HOME);
    restore("CLAUDE_CONFIG_DIR", before.config);
  }
});
