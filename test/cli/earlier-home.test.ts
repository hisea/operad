import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runDoctor } from "../../src/cli/doctor.ts";
import { earlierHomeRefusal, homeOf, isEarlierOperadHome } from "../../src/cli/home.ts";
import { startServe } from "../../src/cli/serve.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const BIN = join(import.meta.dir, "../../bin/operad.ts");
const quiet = { log: () => undefined };

// What the earlier operad leaves in its home.
function earlierHome(root: string): void {
  writeFileSync(join(root, "config.json"), JSON.stringify({ plugins: [{ name: "chat", settings: {} }] }));
  mkdirSync(join(root, "chat"));
  mkdirSync(join(root, "bot"));
  mkdirSync(join(root, "store"));
}

describe("the home folder", () => {
  test("is OPERAD_HOME, else ~/.operad", () => {
    expect(homeOf({})).toBe(join(homedir(), ".operad"));
    expect(homeOf({ OPERAD_HOME: "" })).toBe(join(homedir(), ".operad"));
    expect(homeOf({ OPERAD_HOME: "/tmp/elsewhere" })).toBe("/tmp/elsewhere");
  });
});

describe("the earlier operad's home", () => {
  test("is told by its config.json with none of this server's files; a new home, an empty folder and a missing one are not", async () => {
    const old = await tempRoot();
    earlierHome(old);
    expect(isEarlierOperadHome(old)).toBe(true);
    expect(earlierHomeRefusal(old)).toContain("belongs to the earlier operad");

    for (const own of ["store.sqlite", "serve.json", "projects.json", "agents.json", "bots.json"]) {
      const home = await tempRoot();
      earlierHome(home);
      writeFileSync(join(home, own), "");
      expect(isEarlierOperadHome(home)).toBe(false);
    }
    const fresh = await tempRoot();
    expect(isEarlierOperadHome(fresh)).toBe(false);
    expect(earlierHomeRefusal(join(fresh, "missing"))).toBeUndefined();
    const onlyBots = await tempRoot();
    mkdirSync(join(onlyBots, "bot"));
    mkdirSync(join(onlyBots, "store"));
    expect(isEarlierOperadHome(onlyBots)).toBe(false);
  });

  test("an old home is refused by startServe and doctor, and nothing is written into it", async () => {
    const old = await tempRoot();
    earlierHome(old);
    const before = readdirSync(old).sort();
    await expect(startServe({ home: old, port: 0, ...quiet })).rejects.toThrow("belongs to the earlier operad");
    const lines = await runDoctor({
      home: old,
      port: 0,
      path: "",
      host: {
        platform: "linux",
        uid: 1,
        userHome: "/nowhere",
        run: () => Promise.resolve({ code: 3, out: "inactive\n" }),
        write: () => undefined,
        remove: () => undefined, read: () => undefined, list: () => [],
        exists: () => false,
      },
      service: { platform: "linux", label: "l", program: ["bun", "x"], home: old, port: 0, path: "" },
    });
    expect(lines).toEqual([
      { ok: false, check: "home", detail: (earlierHomeRefusal(old) ?? "").replace(old, "~") },
    ]);
    expect(readdirSync(old).sort()).toEqual(before);
  });

  test("serve in a child process refuses an old home in one line and writes nothing; an empty home starts", async () => {
    const old = await tempRoot();
    earlierHome(old);
    const before = readdirSync(old).sort();
    const child = Bun.spawn({
      cmd: [process.execPath, BIN, "serve", "--home", old, "--port", "0"],
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, err] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(code).toBe(1);
    expect(err.trim().split("\n")).toEqual([
      `${old} belongs to the earlier operad; move that folder aside before starting this one`,
    ]);
    expect(readdirSync(old).sort()).toEqual(before);

    // Every other command that opens the home is refused the same way, and none writes a store.
    for (const args of [
      ["pair", "--home", old],
      ["serve", "token", "--home", old, "--project", "p", "--session", "s"],
      ["serve", "join-code", "--home", old],
      ["serve", "install", "--home", old],
    ]) {
      const other = Bun.spawn({ cmd: [process.execPath, BIN, ...args], stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const [otherCode, otherErr] = await Promise.all([other.exited, new Response(other.stderr).text()]);
      expect(otherCode).toBe(1);
      expect(otherErr).toContain("belongs to the earlier operad");
    }
    expect(readdirSync(old).sort()).toEqual(before);

    const empty = await tempRoot();
    const started = await startServe({ home: empty, port: 0, ...quiet });
    await started.stop();
  });
});
