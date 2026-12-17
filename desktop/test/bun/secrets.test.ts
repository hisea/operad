import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunResult, Runner } from "../../src/bun/run";
import { fileSecrets, securityKeychain } from "../../src/bun/secrets";
import { fileSettings, settingsFolder } from "../../src/bun/settings";

// The keychain tests are the old app's keychain.test.ts.
function recorder(result: Partial<RunResult> = {}) {
  const calls: { command: string; args: readonly string[]; input: string | undefined }[] = [];
  const run: Runner = async (cmd, options = {}) => {
    calls.push({ command: cmd[0] ?? "", args: cmd.slice(1), input: options.input });
    return { code: 0, stdout: "", stderr: "", ...result };
  };
  return { calls, run };
}

describe("securityKeychain", () => {
  test("reads with find-generic-password -w", async () => {
    const { calls, run } = recorder({ stdout: "tok\n" });
    expect(await securityKeychain(run, "svc").get("http://a")).toBe("tok");
    expect(calls[0]?.command).toBe("security");
    expect(calls[0]?.args).toEqual(["find-generic-password", "-s", "svc", "-a", "http://a", "-w"]);
  });

  test("an item that is not there is undefined", async () => {
    const { run } = recorder({ code: 44, stderr: "could not be found" });
    expect(await securityKeychain(run, "svc").get("http://a")).toBeUndefined();
  });

  test("writes on stdin of security -i, never in the arguments", async () => {
    const { calls, run } = recorder();
    await securityKeychain(run, "svc").set("http://a", 'p"w\\');
    expect(calls[0]?.args).toEqual(["-i"]);
    expect(calls[0]?.input).toBe('add-generic-password -U -s "svc" -a "http://a" -w "p\\"w\\\\"\n');
  });

  test("a failed write says so", async () => {
    const { run } = recorder({ code: 1, stderr: "denied" });
    await expect(securityKeychain(run, "svc").set("a", "b")).rejects.toThrow("the keychain could not be written (security exited with 1)");
  });

  test("an error never carries what security printed, which could hold the token", async () => {
    const leak = 'add-generic-password -w "operad_secret": failed';
    const { run } = recorder({ code: 1, stdout: leak, stderr: leak });
    const keychain = securityKeychain(run, "svc");
    for (const call of [() => keychain.get("a"), () => keychain.set("a", "operad_secret"), () => keychain.delete("a")]) {
      const error: unknown = await call().then(
        () => undefined,
        (failed: unknown) => failed,
      );
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain("operad_secret");
    }
  });

  test("deleting what is not there is fine", async () => {
    const { run } = recorder({ code: 44 });
    await securityKeychain(run, "svc").delete("a");
  });
});

describe("fileSecrets", () => {
  test("keeps tokens by address in a file only the person reads", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "desktop-secrets-")), "tokens.json");
    const secrets = fileSecrets(path);
    expect(await secrets.get("http://a")).toBeUndefined();
    await secrets.set("http://a", "one");
    await secrets.set("http://b", "two");
    await secrets.delete("http://a");
    expect(await fileSecrets(path).get("http://a")).toBeUndefined();
    expect(await fileSecrets(path).get("http://b")).toBe("two");
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test("an existing file others could read is made 0600 before a token is written", async () => {
    if (process.platform === "win32") return;
    const path = join(mkdtempSync(join(tmpdir(), "desktop-secrets-")), "tokens.json");
    writeFileSync(path, "{}\n", { mode: 0o644 });
    chmodSync(path, 0o644);
    await fileSecrets(path).set("http://a", "one");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});

describe("settings", () => {
  test("the app's folder per system, apart from the old app's", () => {
    expect(settingsFolder("darwin", {}, "/Users/me")).toBe("/Users/me/Library/Application Support/operad-next");
    expect(settingsFolder("win32", { APPDATA: "C:\\Users\\me\\AppData\\Roaming" }, "C:\\Users\\me")).toEndWith("operad-next");
    expect(settingsFolder("linux", {}, "/home/me")).toBe("/home/me/.config/operad-next");
  });

  test("the choice of server is kept; a missing file is this computer's server", () => {
    const path = join(mkdtempSync(join(tmpdir(), "desktop-settings-")), "desktop.json");
    const settings = fileSettings(path);
    expect(settings.read()).toEqual({ kind: "local" });
    settings.write({ kind: "remote", address: "http://studio.local:8766" });
    expect(fileSettings(path).read()).toEqual({ kind: "remote", address: "http://studio.local:8766" });
    settings.write({ kind: "local" });
    expect(fileSettings(path).read()).toEqual({ kind: "local" });
  });
});
