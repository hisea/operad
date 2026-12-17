import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ServeAlreadyRunning, startServe } from "../../src/cli/serve.ts";
import { defaultBrief } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

afterAll(cleanupTempRoots);

const quiet = { log: () => undefined };

describe("startServe", () => {
  test("one serve for each home: a second is refused, and a stopped one gives the home back", async () => {
    const root = await tempRoot();
    const first = await startServe({ home: root, port: 0, ...quiet });
    await expect(startServe({ home: root, port: 0, ...quiet })).rejects.toBeInstanceOf(ServeAlreadyRunning);
    expect(existsSync(join(root, "serve.json"))).toBe(true);
    await first.stop();
    expect(existsSync(join(root, "serve.json"))).toBe(false);
    const again = await startServe({ home: root, port: 0, ...quiet });
    await again.stop();
    await again.stop();
  });

  test("two homes run side by side", async () => {
    const [a, b] = [await tempRoot(), await tempRoot()];
    const one = await startServe({ home: a, port: 0, ...quiet });
    const two = await startServe({ home: b, port: 0, ...quiet });
    expect(one.port).not.toBe(two.port);
    await one.stop();
    await two.stop();
  });

  test("a broken settings file stops the start and leaves the home free", async () => {
    const root = await tempRoot();
    writeFileSync(join(root, "agents.json"), "{ nope");
    await expect(startServe({ home: root, port: 0, ...quiet })).rejects.toThrow("agents.json");
    writeFileSync(join(root, "agents.json"), "{}");
    writeFileSync(join(root, "projects.json"), "[]");
    await expect(startServe({ home: root, port: 0, ...quiet })).rejects.toThrow("projects.json");
    writeFileSync(join(root, "projects.json"), "{}");
    await (await startServe({ home: root, port: 0, ...quiet })).stop();
  });

  test("a project with no brief gets both defaults, keeps an existing file, and a newly added project gets them too", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home);
    const one = join(root, "one");
    const two = join(root, "two");
    mkdirSync(join(one, ".operad", "brief"), { recursive: true });
    writeFileSync(join(one, ".operad", "brief", "work.md"), "my work brief\n");
    mkdirSync(join(two, ".operad", "brief"), { recursive: true });
    writeFileSync(
      join(home, "projects.json"),
      JSON.stringify({ projects: { one: { path: one } } }),
    );
    const logged: string[] = [];
    const serve = await startServe({ home, port: 0, log: (line) => logged.push(line) });
    try {
      expect(readFileSync(join(one, ".operad", "brief", "work.md"), "utf8")).toBe(
        "my work brief\n",
      );
      expect(readFileSync(join(one, ".operad", "brief", "review.md"), "utf8")).toBe(
        defaultBrief("review"),
      );
      expect(logged.some((line) => line.includes("review.md") && line.includes("commit"))).toBe(
        true,
      );

      writeFileSync(
        join(home, "projects.json"),
        JSON.stringify({ projects: { one: { path: one }, two: { path: two } } }),
      );
      await waitForFile(join(two, ".operad", "brief", "work.md"));
      await waitForFile(join(two, ".operad", "brief", "review.md"));
      expect(readFileSync(join(two, ".operad", "brief", "work.md"), "utf8")).toBe(
        defaultBrief("work"),
      );
      expect(readFileSync(join(two, ".operad", "brief", "review.md"), "utf8")).toBe(
        defaultBrief("review"),
      );
      expect(
        logged.some(
          (line) =>
            line.includes(".operad/brief/work.md") &&
            line.includes(".operad/brief/review.md") &&
            line.includes("commit"),
        ),
      ).toBe(true);
    } finally {
      await serve.stop();
    }
  });

  test("a port that is taken stops the start and leaves the home free", async () => {
    const root = await tempRoot();
    const held = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    await expect(startServe({ home: root, port: held.port ?? 0, ...quiet })).rejects.toThrow();
    await held.stop(true);
    expect(existsSync(join(root, "serve.json"))).toBe(false);
    await (await startServe({ home: root, port: 0, ...quiet })).stop();
  });
});
