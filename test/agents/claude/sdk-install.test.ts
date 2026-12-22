/**
 * The Claude Agent SDK loader: a source checkout uses node_modules, an
 * installed copy downloads the pinned tarball once from the registry after
 * checking its lock-file integrity, unpacks it safely beside its final folder,
 * and records one clear line when a download fails.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import {
  CLAUDE_SDK_INTEGRITY,
  CLAUDE_SDK_PACKAGE,
  CLAUDE_SDK_VERSION,
  ClaudeSdkError,
  checkoutClaudeSdkEntry,
  ensureClaudeSdk,
  extractClaudeSdkArchive,
  homeClaudeSdkDir,
  readClaudeSdkFailure,
} from "../../../src/agents/claude/sdk-install.ts";
import { makeAdapter } from "../../../src/cli/adapters.ts";
import { cleanupTempRoots, tempRoot } from "../../support.ts";

const ROOT = resolve(import.meta.dir, "../../..");
const TEMP_PREFIX = ".claude-agent-sdk-";

interface TarEntry {
  readonly name: string;
  readonly data?: string | Uint8Array;
  readonly type?: "0" | "2" | "5";
  readonly linkname?: string;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((total, part) => total + part.length, 0);
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

function tarHeader(entry: TarEntry, size: number): Uint8Array {
  const block = new Uint8Array(512);
  const encoder = new TextEncoder();
  const write = (text: string, offset: number, length: number): void => {
    block.set(encoder.encode(text).slice(0, length), offset);
  };
  write(entry.name, 0, 100);
  write("0000644\0", 100, 8);
  write("0000000\0", 108, 8);
  write("0000000\0", 116, 8);
  write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12);
  write("00000000000\0", 136, 12);
  write("        ", 148, 8);
  write(entry.type ?? "0", 156, 1);
  write(entry.linkname ?? "", 157, 100);
  write("ustar\0", 257, 6);
  write("00", 263, 2);
  let sum = 0;
  for (const byte of block) sum += byte;
  write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return block;
}

function tarGz(entries: readonly TarEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const entry of entries) {
    const data =
      entry.data === undefined
        ? new Uint8Array(0)
        : typeof entry.data === "string"
          ? encoder.encode(entry.data)
          : entry.data;
    parts.push(tarHeader(entry, data.length));
    if (data.length > 0) {
      parts.push(data);
      const rest = (512 - (data.length % 512)) % 512;
      if (rest > 0) parts.push(new Uint8Array(rest));
    }
  }
  parts.push(new Uint8Array(1024));
  return gzipSync(concat(parts));
}

function packageEntries(index = "export function query() { throw new Error('unused'); }\n"): TarEntry[] {
  return [
    { name: "package/", type: "5" },
    {
      name: "package/package.json",
      data: JSON.stringify({
        name: CLAUDE_SDK_PACKAGE,
        version: CLAUDE_SDK_VERSION,
        type: "module",
        exports: { ".": "./index.js" },
      }),
    },
    { name: "package/index.js", data: index },
  ];
}

function integrityOf(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

function sourcePackage(root: string): string {
  const source = join(root, "server", "node_modules", "@anthropic-ai", "claude-agent-sdk");
  mkdirSync(source, { recursive: true });
  writeFileSync(
    join(source, "package.json"),
    JSON.stringify({
      name: CLAUDE_SDK_PACKAGE,
      version: CLAUDE_SDK_VERSION,
      type: "module",
      exports: { ".": "./index.js" },
    }),
  );
  writeFileSync(join(source, "index.js"), "export function query() { return undefined; }\n");
  return join(source, "index.js");
}

interface Registry {
  readonly url: string;
  readonly requests: () => number;
  readonly paths: readonly string[];
  readonly stop: () => Promise<void>;
}

const registries: Registry[] = [];

function registry(
  handler: (request: Request, count: number) => Response | Promise<Response>,
): Registry {
  let requests = 0;
  const paths: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      requests += 1;
      paths.push(new URL(request.url).pathname);
      return await handler(request, requests);
    },
  });
  const made: Registry = {
    url: server.url.origin,
    requests: () => requests,
    paths,
    stop: async () => {
      await server.stop(true);
    },
  };
  registries.push(made);
  return made;
}

afterEach(async () => {
  for (const made of registries.splice(0)) await made.stop();
});

afterAll(cleanupTempRoots);

describe("the pinned package", () => {
  test("the version and integrity are the lock file's, and the SDK is not a runtime dependency", () => {
    const packageJson = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(packageJson.dependencies?.[CLAUDE_SDK_PACKAGE]).toBeUndefined();
    expect(packageJson.devDependencies?.[CLAUDE_SDK_PACKAGE]).toBe(CLAUDE_SDK_VERSION);
    const lock = readFileSync(join(ROOT, "bun.lock"), "utf8");
    const line = lock
      .split("\n")
      .find((entry) => entry.trimStart().startsWith(`"${CLAUDE_SDK_PACKAGE}": [`));
    expect(line).toContain(`"${CLAUDE_SDK_PACKAGE}@${CLAUDE_SDK_VERSION}"`);
    expect(line).toContain(`"${CLAUDE_SDK_INTEGRITY}"`);
  });

  test("a source checkout resolves the package from the server's folder and downloads nothing", async () => {
    const root = await tempRoot("operad-sdk-checkout-");
    const entry = sourcePackage(root);
    const home = join(root, "home");
    expect(checkoutClaudeSdkEntry(join(root, "server"))).toBe(entry);
    const served = registry(() => new Response("unused"));
    const found = await ensureClaudeSdk(home, {
      serverRoot: join(root, "server"),
      registry: served.url,
      fetch: () => Promise.reject(new Error("the source checkout must not fetch")),
    });
    expect(found).toBe(entry);
    expect(served.requests()).toBe(0);
    expect(existsSync(join(home, "plugins"))).toBe(false);
  });

  test("a source checkout clears a recorded download failure", async () => {
    const root = await tempRoot("operad-sdk-checkout-clear-");
    const entry = sourcePackage(root);
    const home = join(root, "home");
    mkdirSync(join(home, "plugins"), { recursive: true });
    writeFileSync(
      join(home, "plugins", "claude-sdk-error.json"),
      JSON.stringify({ message: "claude could not be started: its files could not be downloaded" }),
    );
    expect(readClaudeSdkFailure(home)).toBeString();
    const served = registry(() => new Response("unused"));
    const found = await ensureClaudeSdk(home, {
      serverRoot: join(root, "server"),
      registry: served.url,
      fetch: () => Promise.reject(new Error("the source checkout must not fetch")),
    });
    expect(found).toBe(entry);
    expect(readClaudeSdkFailure(home)).toBeUndefined();
    expect(served.requests()).toBe(0);
  });
});

describe("a download from the registry", () => {
  test("right hash: installs the pinned tarball outside the app and returns its entry", async () => {
    const root = await tempRoot("operad-sdk-download-");
    const archive = tarGz(packageEntries("export const marker = 'downloaded';\nexport function query() {}\n"));
    const served = registry(() => new Response(archive));
    const home = join(root, "home");
    const entry = await ensureClaudeSdk(home, {
      serverRoot: join(root, "not-a-checkout"),
      registry: served.url,
      integrity: integrityOf(archive),
    });
    expect(entry).toBe(join(homeClaudeSdkDir(home), "index.js"));
    expect(readFileSync(entry, "utf8")).toContain("downloaded");
    expect(served.requests()).toBe(1);
    expect(served.paths[0]).toBe(
      `/${CLAUDE_SDK_PACKAGE}/-/claude-agent-sdk-${CLAUDE_SDK_VERSION}.tgz`,
    );
    const parent = resolve(homeClaudeSdkDir(home), "..");
    expect(readdirSync(parent).filter((name) => name.startsWith(TEMP_PREFIX))).toEqual([]);
    expect(readClaudeSdkFailure(home)).toBeUndefined();
  });

  test("a second start with the installed copy downloads nothing", async () => {
    const root = await tempRoot("operad-sdk-second-");
    const archive = tarGz(packageEntries());
    const served = registry(() => new Response(archive));
    const home = join(root, "home");
    const options = {
      serverRoot: join(root, "not-a-checkout"),
      registry: served.url,
      integrity: integrityOf(archive),
    };
    const first = await ensureClaudeSdk(home, options);
    const second = await ensureClaudeSdk(home, options);
    expect(second).toBe(first);
    expect(served.requests()).toBe(1);
  });

  test("wrong hash: refuses before unpacking, keeps one clear line for doctor, and the next try starts clean", async () => {
    const root = await tempRoot("operad-sdk-hash-");
    const badBodies = [
      new TextEncoder().encode("this is not a tarball"),
      tarGz([{ name: "package/../escape.txt", data: "escape" }]),
    ];
    let body = badBodies[0] ?? new Uint8Array();
    const served = registry(() => new Response(body));
    const home = join(root, "home");
    const options = {
      serverRoot: join(root, "not-a-checkout"),
      registry: served.url,
      integrity: integrityOf(new Uint8Array([1, 2, 3])),
    };
    const checksum = "claude's files did not match the expected checksum";
    for (const bad of badBodies) {
      body = bad;
      const failed = await ensureClaudeSdk(home, options).catch((error: unknown) => error);
      expect(failed).toBeInstanceOf(ClaudeSdkError);
      const line = (failed as ClaudeSdkError).message;
      expect(line).toBe(checksum);
      expect(readClaudeSdkFailure(home)).toBe(line);
      expect(existsSync(homeClaudeSdkDir(home))).toBe(false);
      expect(existsSync(join(home, "plugins", "node_modules", "@anthropic-ai", "escape.txt"))).toBe(false);
      const parent = resolve(homeClaudeSdkDir(home), "..");
      expect(existsSync(parent) ? readdirSync(parent).filter((name) => name.startsWith(TEMP_PREFIX)) : []).toEqual([]);
    }

    body = tarGz(packageEntries("export const marker = 'second';\nexport function query() {}\n"));
    const fixed = await ensureClaudeSdk(home, {
      ...options,
      integrity: integrityOf(body),
    });
    expect(readFileSync(fixed, "utf8")).toContain("second");
    expect(readClaudeSdkFailure(home)).toBeUndefined();
    expect(served.requests()).toBe(badBodies.length + 1);
  });

  test("a failed download leaves a fake agent session starting and ending as usual", async () => {
    const root = await tempRoot("operad-sdk-other-agent-");
    const archive = tarGz(packageEntries());
    const served = registry(() => new Response(archive));
    const home = join(root, "home");
    const failed = await ensureClaudeSdk(home, {
      serverRoot: join(root, "not-a-checkout"),
      registry: served.url,
      integrity: integrityOf(new Uint8Array([1, 2, 3])),
    }).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(ClaudeSdkError);
    expect(readClaudeSdkFailure(home)).toBeString();

    const adapter = makeAdapter("fake");
    const session = await adapter.start({ cwd: root, prompt: "hello", access: {} });
    const events = [];
    for await (const event of session.events) events.push(event);
    expect(events).toEqual([
      { type: "text", text: "Written." },
      { type: "end", reason: "done", sessionId: "fake-1" },
    ]);
  });

  test("an interrupted download fails in one line and the next try starts clean", async () => {
    const root = await tempRoot("operad-sdk-interrupted-");
    const archive = tarGz(packageEntries());
    const served = registry((_request, count) => {
      if (count === 1) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([31, 139, 8, 0]));
              controller.error(new Error("connection dropped"));
            },
          }),
        );
      }
      return new Response(archive);
    });
    const home = join(root, "home");
    const base = {
      serverRoot: join(root, "not-a-checkout"),
      registry: served.url,
      integrity: integrityOf(archive),
    };
    const failed = await ensureClaudeSdk(home, base).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(ClaudeSdkError);
    const line = (failed as ClaudeSdkError).message;
    expect(line.startsWith("claude could not be started: its files could not be downloaded")).toBe(true);
    expect(line).not.toContain("\n");
    expect(readClaudeSdkFailure(home)).toBe(line);
    expect(existsSync(homeClaudeSdkDir(home))).toBe(false);

    const entry = await ensureClaudeSdk(home, base);
    expect(entry).toBe(join(homeClaudeSdkDir(home), "index.js"));
    expect(readClaudeSdkFailure(home)).toBeUndefined();
    expect(served.requests()).toBe(2);
  });

  test("a stop during a download ends it, leaves nothing behind, and a session waiting for it goes on", async () => {
    const root = await tempRoot("operad-sdk-stop-");
    const archive = tarGz(packageEntries("export const marker = 'after stop';\nexport function query() {}\n"));
    const started = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const served = registry((_request, count) => {
      if (count === 1) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([31, 139, 8, 0]));
              started.resolve();
            },
            cancel() {
              cancelled.resolve();
            },
          }),
        );
      }
      return new Response(archive);
    });
    const home = join(root, "home");
    const base = {
      serverRoot: join(root, "not-a-checkout"),
      registry: served.url,
      integrity: integrityOf(archive),
    };
    const stop = new AbortController();
    const first = ensureClaudeSdk(home, { ...base, signal: stop.signal }).catch((error: unknown) => error);
    await started.promise;
    const second = ensureClaudeSdk(home, base);
    stop.abort();
    const stopped = await first;
    expect(stopped).toBeInstanceOf(Error);
    expect((stopped as Error).name).toBe("AbortError");
    await cancelled.promise;
    expect(await second).toBe(join(homeClaudeSdkDir(home), "index.js"));
    expect(readFileSync(join(homeClaudeSdkDir(home), "index.js"), "utf8")).toContain("after stop");
    expect(served.requests()).toBe(2);
    expect(readClaudeSdkFailure(home)).toBeUndefined();
    const parent = resolve(homeClaudeSdkDir(home), "..");
    expect(readdirSync(parent).filter((name) => name.startsWith(TEMP_PREFIX))).toEqual([]);
  });

  test("a session that stops while waiting for the download ends its wait and the download goes on", async () => {
    const root = await tempRoot("operad-sdk-wait-stop-");
    const archive = tarGz(packageEntries());
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const waitEntered = Promise.withResolvers<void>();
    const served = registry(async (_request, count) => {
      if (count === 1) {
        started.resolve();
        await release.promise;
      }
      return new Response(archive);
    });
    const home = join(root, "home");
    const base = {
      serverRoot: join(root, "not-a-checkout"),
      registry: served.url,
      integrity: integrityOf(archive),
    };
    const first = ensureClaudeSdk(home, base);
    await started.promise;
    const stop = new AbortController();
    const waiting = ensureClaudeSdk(home, {
      ...base,
      signal: stop.signal,
      wait: (_ms, signal) => {
        waitEntered.resolve();
        if (signal === undefined) return Promise.reject(new Error("no stop signal"));
        return new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason ?? new Error("stopped")), { once: true });
        });
      },
    }).catch((error: unknown) => error);
    await waitEntered.promise;
    stop.abort();
    const stopped = await waiting;
    expect(stopped).toBeInstanceOf(Error);
    expect((stopped as Error).name).toBe("AbortError");
    release.resolve();
    expect(await first).toBe(join(homeClaudeSdkDir(home), "index.js"));
    expect(served.requests()).toBe(1);
    expect(readClaudeSdkFailure(home)).toBeUndefined();
  });

  test("two sessions that need the SDK at once make one download", async () => {
    const root = await tempRoot("operad-sdk-once-");
    const archive = tarGz(packageEntries());
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let seen: () => void = () => undefined;
    const requestSeen = new Promise<void>((resolve) => {
      seen = resolve;
    });
    const served = registry(async (_request, count) => {
      if (count === 1) {
        seen();
        await gate;
      }
      return new Response(archive);
    });
    const home = join(root, "home");
    let wake: (() => void) | undefined;
    let waiting: () => void = () => undefined;
    const waitSeen = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    const options = {
      serverRoot: join(root, "not-a-checkout"),
      registry: served.url,
      integrity: integrityOf(archive),
      wait: () =>
        new Promise<void>((resolve) => {
          wake = resolve;
          waiting();
        }),
    };
    const first = ensureClaudeSdk(home, options);
    const second = ensureClaudeSdk(home, options);
    await Promise.all([requestSeen, waitSeen]);
    release();
    const firstEntry = await first;
    wake?.();
    const secondEntry = await second;
    expect(secondEntry).toBe(firstEntry);
    expect(served.requests()).toBe(1);
  });
});

describe("unpacking the tarball", () => {
  test("an entry that leaves the folder is refused and nothing is written outside it", async () => {
    const root = await tempRoot("operad-sdk-escape-");
    for (const [index, entry] of [
      { name: "package/../escape.txt", data: "escape" },
      { name: "../escape.txt", data: "escape" },
      { name: "/absolute.txt", data: "escape" },
      { name: "package/link", type: "2" as const, linkname: "/etc/passwd" },
    ].entries()) {
      const destination = join(root, `dest-${index}`);
      expect(() => extractClaudeSdkArchive(tarGz([entry]), destination)).toThrow(ClaudeSdkError);
      expect(existsSync(join(destination, "escape.txt"))).toBe(false);
      expect(existsSync(join(root, "escape.txt"))).toBe(false);
      expect(existsSync(join(destination, "absolute.txt"))).toBe(false);
      expect(existsSync(join(destination, "link"))).toBe(false);
    }
  });

  test("a normal tarball unpacks its package files into the fresh folder", async () => {
    const root = await tempRoot("operad-sdk-unpack-");
    const destination = join(root, "fresh");
    extractClaudeSdkArchive(tarGz(packageEntries("export const ok = true;\n")), destination);
    expect(readFileSync(join(destination, "index.js"), "utf8")).toContain("ok = true");
    expect(JSON.parse(readFileSync(join(destination, "package.json"), "utf8"))).toMatchObject({
      name: CLAUDE_SDK_PACKAGE,
      version: CLAUDE_SDK_VERSION,
    });
  });
});
