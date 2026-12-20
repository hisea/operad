import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  SWIFT_FILE,
  TYPESCRIPT_FILE,
  checkDescription,
  generatedFiles,
  staleFiles,
} from "../../scripts/generate-api.ts";
import { API, matchRoute, readDescription, routesOf, schemaProblem, type ApiDescription } from "../../src/connection/api.ts";
import { CHANGE_STREAM_OPERATION, STREAM_OPERATION, TERMINAL_STREAM_OPERATION } from "../../src/connection/http.ts";
import { HANDLERS } from "../../src/connection/resources.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

function copy(): ApiDescription {
  return JSON.parse(JSON.stringify(API)) as ApiDescription;
}

describe("the description", () => {
  test("validates: OpenAPI 3.1, every reference resolves, every schema is one the generator types", () => {
    expect(checkDescription(API)).toEqual([]);
  });

  test("the check finds an inline object, a lost reference and a path parameter with no definition", () => {
    const broken = copy() as unknown as {
      paths: Record<string, Record<string, { parameters?: unknown[] }>>;
      components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
    };
    const bot = broken.components.schemas.Bot;
    if (bot?.properties === undefined) throw new Error("no Bot schema");
    bot.properties.extra = { type: "object" };
    bot.properties.lost = { $ref: "#/components/schemas/Nothing" };
    const read = broken.paths["/v1/bots/{bot}"]?.get;
    if (read === undefined) throw new Error("no readBot");
    read.parameters = [];
    expect(checkDescription(broken as unknown as ApiDescription)).toEqual([
      "schema Bot.extra: only a $ref, a primitive or an array of them may be inline",
      "schema Bot.lost: #/components/schemas/Nothing does not resolve",
      "GET /v1/bots/{bot}: no path parameter bot",
    ]);
  });

  test("every operation it describes is served, and the server serves nothing else", () => {
    const described = routesOf(API).map((route) => route.operation.operationId).sort();
    expect([...Object.keys(HANDLERS), STREAM_OPERATION, CHANGE_STREAM_OPERATION, TERMINAL_STREAM_OPERATION].sort()).toEqual(described);
  });

  test("the file on disk is the description the server reads", () => {
    expect(readDescription()).toEqual(API);
  });

  test("routes match by path and method", () => {
    const routes = routesOf(API);
    const found = matchRoute(routes, "POST", "/v1/chats/project-alpha/questions/q%201/answer");
    expect(found.kind === "found" ? [found.route.operation.operationId, found.params] : found).toEqual([
      "answerQuestion",
      { chat: "project-alpha", question: "q 1" },
    ]);
    expect(matchRoute(routes, "PUT", "/v1/inbox")).toEqual({ kind: "method", allow: ["GET"] });
    expect(matchRoute(routes, "GET", "/v1/inbox/x")).toEqual({ kind: "none" });
  });

  test("a body is checked against its schema", () => {
    const schema = { $ref: "#/components/schemas/OpenTask" } as const;
    expect(schemaProblem(API, schema, { title: "a", text: "b" })).toBeUndefined();
    expect(schemaProblem(API, schema, { title: "a", text: "  " })).toBe('"text" must not be empty');
    expect(schemaProblem(API, schema, { title: "a", text: "b", done: "never" })).toBe('"done" must be one of accept, checks');
    expect(schemaProblem(API, schema, { title: "a", text: "b", after: [1] })).toBe('"after"[0] must be a string');
    expect(schemaProblem(API, schema, { title: "a", text: "b", colour: "red" })).toBe('the body has an unknown field "colour"');
    const event = { $ref: "#/components/schemas/ChatEvent" } as const;
    expect(schemaProblem(API, event, { type: "output", from: 0, text: "x" })).toBeUndefined();
    expect(schemaProblem(API, event, { type: "item", index: 0, at: 0, item: { kind: "thinking", text: "x" } })).toBeUndefined();
    expect(schemaProblem(API, event, { type: "item", index: 0, item: { kind: "thinking", text: "x" } })).toBe('the body needs "at"');
    expect(schemaProblem(API, event, { type: "item", at: 0, item: { kind: "thinking", text: "x" } })).toBe('the body needs "index"');
    expect(schemaProblem(API, event, { type: "noise" })).toBe('the body: type "noise" is not one of the kinds');
  });
});

describe("the generated files", () => {
  test("are up to date with the description", () => {
    expect(staleFiles()).toEqual([]);
  });

  test("a file that differs from the description is out of date", async () => {
    const root = await tempRoot();
    for (const [path, text] of Object.entries(generatedFiles())) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    expect(staleFiles(root)).toEqual([]);
    const changed = copy() as unknown as { components: { schemas: Record<string, { description?: string }> } };
    const bot = changed.components.schemas.Bot;
    if (bot === undefined) throw new Error("no Bot schema");
    bot.description = "A bot, described again.";
    expect(staleFiles(root, changed as unknown as ApiDescription)).toEqual([TYPESCRIPT_FILE, SWIFT_FILE]);
    writeFileSync(join(root, SWIFT_FILE), "// edited by hand\n");
    expect(staleFiles(root)).toEqual([SWIFT_FILE]);
  });

  test("a body or an answer of bytes must be a binary string, and the clients send and read it as bytes", () => {
    const broken = copy() as unknown as {
      paths: Record<string, Record<string, { requestBody?: { content: Record<string, { schema: unknown }> }; responses: Record<string, { content?: Record<string, { schema: unknown }> }> }>>;
    };
    const upload = broken.paths["/v1/chats/{chat}/uploads"]?.post;
    const read = broken.paths["/v1/chats/{chat}/messages/{message}/files/{file}"]?.get;
    if (upload?.requestBody === undefined || read === undefined) throw new Error("no file operations");
    upload.requestBody.content["application/octet-stream"] = { schema: { type: "string" } };
    const answer = read.responses["200"]?.content?.["application/octet-stream"];
    if (answer === undefined) throw new Error("no file answer");
    answer.schema = { $ref: "#/components/schemas/Upload" };
    expect(checkDescription(broken as unknown as ApiDescription)).toEqual([
      "POST /v1/chats/{chat}/uploads: a body of bytes is the only body, a binary string",
      "GET /v1/chats/{chat}/messages/{message}/files/{file}: answers bytes as a binary string",
    ]);
    const typescript = generatedFiles()[TYPESCRIPT_FILE] ?? "";
    expect(typescript).toContain("uploadFile(chat: string, bytes: Blob,");
    expect(typescript).toContain("readMessageFile(chat: string, message: string, file: string, signal?: AbortSignal): Promise<Response>;");
  });

  test("say they are generated, and give a request for every operation", () => {
    const files = generatedFiles();
    const typescript = files[TYPESCRIPT_FILE] ?? "";
    const swift = files[SWIFT_FILE] ?? "";
    for (const text of [typescript, swift]) {
      expect(text.split("\n")[0]).toStartWith("// Generated by scripts/generate-api.ts from src/connection/api.json.");
    }
    for (const route of routesOf(API)) {
      const id = route.operation.operationId;
      expect(typescript).toContain(`    ${id}: (`);
      // A stream, and a file's bytes in or out, are a request the app sends itself.
      const stream =
        id === STREAM_OPERATION ||
        id === CHANGE_STREAM_OPERATION ||
        id === TERMINAL_STREAM_OPERATION ||
        id === "uploadFile" ||
        id === "readMessageFile";
      expect(swift).toContain(stream ? `public func ${id}Request(` : `public func ${id}(`);
    }
    for (const name of Object.keys(API.components.schemas)) {
      expect(typescript).toMatch(new RegExp(`export (interface|type) ${name}\\b`));
      expect(swift).toMatch(new RegExp(`public (struct|enum) ${name}\\b`));
    }
  });
});
