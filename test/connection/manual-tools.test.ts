/** The user manual as a bot's session and a session that leads tasks search and read it, through the server, each with its own credential. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { reviewChatId } from "../../src/bots/index.ts";
import { createSessionToken, issueBotTools, REVIEW_TOOL_NAMES } from "../../src/index.ts";
import { readSchema, settingLine, settingRows } from "../../scripts/manual.ts";
import { cleanupTempRoots } from "../support.ts";
import { fixture, ok, post, refused, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

const FOLDER = join(import.meta.dir, "../../docs/user");

let open: Fixture | undefined;
afterEach(async () => {
  await open?.stop();
  open = undefined;
});

/** The credential a session of the bot is really started with: the file the server wrote for it. */
async function botSession(): Promise<{ readonly f: Fixture; readonly token: string }> {
  const f = await fixture();
  open = f;
  const directory = join(f.root, "credentials");
  const tools = issueBotTools({ store: f.store, url: () => f.server.url, directory }, "ada");
  expect(tools?.operad.tools).toContain("search_manual");
  expect(tools?.operad.tools).toContain("read_manual");
  const [file] = readdirSync(directory);
  return { f, token: readFileSync(join(directory, file ?? ""), "utf8") };
}

interface Read {
  readonly page: string;
  readonly title: string;
  readonly from: number;
  readonly to: number;
  readonly lines: number;
  readonly text: string;
  readonly next?: number;
}

async function read(f: Fixture, token: string, page: string, from?: number): Promise<Read> {
  return (await ok(f, "read_manual", { page, ...(from === undefined ? {} : { from }) }, token)) as unknown as Read;
}

describe("the manual in a bot's session", () => {
  test("a setting is found by its name, with its page and its line, and the page gives its type, default and what it does", async () => {
    const { f, token } = await botSession();
    const found = (await ok(f, "search_manual", { query: "stallSecs" }, token)) as unknown as {
      results: { page: string; title: string; line: number; text: string }[];
    };
    const row = settingRows(readSchema("src/agents/agents.schema.json")).find((one) => one.path === "agents.<agent>.stallSecs");
    if (row === undefined) throw new Error("no such setting");
    const hit = found.results.find((one) => one.text === settingLine(row));
    expect(hit).toMatchObject({ page: "settings-agents.md", title: "Agents settings" });
    const page = await read(f, token, "settings-agents.md", hit?.line);
    expect(page.text.split("\n")[0]).toBe(settingLine(row));
  });

  test("a page that holds only some of the words is not found, and one with them in its title comes first", async () => {
    const { f, token } = await botSession();
    const pages = async (query: string): Promise<string[]> => {
      const found = (await ok(f, "search_manual", { query }, token)) as unknown as { results: { page: string }[] };
      return found.results.map((one) => one.page);
    };
    expect((await pages("worker nodes"))[0]).toBe("worker-nodes.md");
    expect(await pages("fingerprint stallSecs")).toEqual([]);
  });

  test("every page can be read to its end, part by part, from the index on", async () => {
    const { f, token } = await botSession();
    const index = await read(f, token, "index.md");
    expect(index.title).toBe("operad user manual");
    const names = readdirSync(FOLDER).filter((name) => name.endsWith(".md"));
    for (const name of names) {
      const parts: string[] = [];
      let from: number | undefined = 1;
      while (from !== undefined) {
        const part: Read = await read(f, token, name.replace(".md", ""), from);
        expect(part.to - part.from).toBeLessThan(200);
        parts.push(part.text);
        from = part.next;
      }
      const whole = readFileSync(join(FOLDER, name), "utf8").replaceAll(/^<!-- .* -->\n\n?/gmu, "").trimEnd();
      expect([name, parts.join("\n") === whole]).toEqual([name, true]);
    }
  });

  test("a page there is none of is refused with the names there are, and no file beside the manual is read", async () => {
    const { f, token } = await botSession();
    const unknown = await refused(f, "read_manual", { page: "nothing" }, token);
    expect(unknown).toContain('the manual has no page "nothing"');
    expect(unknown).toContain("settings-bots.md");
    expect(await refused(f, "read_manual", { page: "../../README.md" }, token)).toContain("the manual has no page");
    expect(await refused(f, "read_manual", { page: "index.md", from: 100_000 }, token)).toContain("index.md has lines 1 to");
  });

  test("a session that leads tasks has the two tools and reads the same pages; a bot's review has neither", async () => {
    const { f, token } = await botSession();
    const leading = createSessionToken(f.store, { session: "alpha-lead", projects: ["alpha"] }).token;
    const response = await post(f.server.url, leading, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const names = ((await response.json()) as { result: { tools: { name: string }[] } }).result.tools.map((tool) => tool.name);
    expect(names.filter((name) => name.includes("manual")).sort()).toEqual(["read_manual", "search_manual"]);
    expect(await read(f, leading, "queues.md")).toEqual(await read(f, token, "queues.md"));
    expect(await ok(f, "search_manual", { query: "acceptByPerson" }, leading)).toEqual(await ok(f, "search_manual", { query: "acceptByPerson" }, token));
    expect(REVIEW_TOOL_NAMES.filter((name) => name.includes("manual"))).toEqual([]);
    const review = createSessionToken(f.store, { session: reviewChatId("ada"), projects: [], bot: "ada" }).token;
    const asked = await post(f.server.url, review, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_manual", arguments: { page: "index.md" } } });
    expect(await asked.json()).toMatchObject({ error: { message: 'unknown tool "read_manual"' } });
  });
});
