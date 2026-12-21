/** The person lists a bot's memory file's backups and restores one over HTTP, through the apps' generated requests. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { backUpMemoryFile, listMemoryBackups, memoryVersion } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { httpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

async function refusal(call: Promise<unknown>): Promise<OperadApiError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof OperadApiError) return error;
    throw error;
  }
  throw new Error("the request was not refused");
}

async function world() {
  const home = await tempRoot();
  const written: [string, readonly string[]][] = [];
  const f = await httpFixture({ home, memoryWritten: (bot, paths) => written.push([bot, paths]) });
  const helper = f.bots.find("helper");
  if (helper === undefined) throw new Error("no helper");
  const file = (path: string): string => join(helper.ownFolder, "memory", path);
  const put = (path: string, text: string): void => {
    mkdirSync(join(file(path), ".."), { recursive: true });
    writeFileSync(file(path), text);
  };
  return { f, home, helper, file, put, written };
}

describe("a bot's memory backups over HTTP", () => {
  test("lists a file's version and backups, the newest first", async () => {
    const w = await world();
    w.put("index.md", "- one\n");
    backUpMemoryFile(w.home, w.helper, "index.md", { clock: () => 1_000 });
    w.put("index.md", "- two\n");
    backUpMemoryFile(w.home, w.helper, "index.md", { clock: () => 2_000 });
    w.put("index.md", "- three\n");
    const list = await w.f.api.listMemoryBackups("helper", { path: "index.md" });
    expect(list.path).toBe("index.md");
    expect(list.version).toBe(memoryVersion("- three\n"));
    expect(list.backups.map((backup) => backup.at)).toEqual([2_000, 1_000]);
    expect(list.backups[0]?.hash).toBe(new Bun.CryptoHasher("sha256").update("- two\n").digest("hex"));
    await w.f.stop();
  });

  test("restores one against the file's version, keeping the file as it is first, and tells the check after a round", async () => {
    const w = await world();
    w.put("instructions.md", "# Instructions\n\nBe brief.\n");
    backUpMemoryFile(w.home, w.helper, "instructions.md", { clock: () => 1_000 });
    w.put("instructions.md", "# Instructions\n\nBe long.\n");
    const list = await w.f.api.listMemoryBackups("helper", { path: "instructions.md" });
    const backup = list.backups[0]?.id ?? "";
    const restored = await w.f.api.restoreMemoryBackup("helper", { path: "instructions.md", backup, version: list.version });
    expect(readFileSync(w.file("instructions.md"), "utf8")).toBe("# Instructions\n\nBe brief.\n");
    expect(restored.version).toBe(memoryVersion("# Instructions\n\nBe brief.\n"));
    const kept = listMemoryBackups(w.home, "helper", "instructions.md").find((one) => one.id === restored.backup);
    expect(readFileSync(kept?.file ?? "", "utf8")).toBe("# Instructions\n\nBe long.\n");
    expect(w.written).toEqual([["helper", ["instructions.md"]]]);
    await w.f.stop();
  });

  test("a stale version, a backup the file does not have and a path out are refused, and nothing changes", async () => {
    const w = await world();
    w.put("index.md", "- one\n");
    backUpMemoryFile(w.home, w.helper, "index.md", { clock: () => 1_000 });
    w.put("index.md", "- two\n");
    const [backup] = listMemoryBackups(w.home, "helper", "index.md");
    const stale = await refusal(w.f.api.restoreMemoryBackup("helper", { path: "index.md", backup: backup?.id ?? "", version: memoryVersion("- one\n") }));
    expect(stale.status).toBe(409);
    expect(stale.message).toContain("is not at the version you give");
    const missing = await refusal(w.f.api.restoreMemoryBackup("helper", { path: "index.md", backup: "2020-01-01T00-00-00-000Z", version: memoryVersion("- two\n") }));
    expect(missing.message).toContain("has no backup");
    const out = await refusal(w.f.api.listMemoryBackups("helper", { path: "../../other/memory/index.md" }));
    expect(out.status).toBe(409);
    expect(readFileSync(w.file("index.md"), "utf8")).toBe("- two\n");
    expect(w.written).toEqual([]);
    await w.f.stop();
  });
});
