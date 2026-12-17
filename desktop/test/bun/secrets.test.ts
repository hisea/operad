import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Connection } from "../../src/bun/connection";
import type { RunResult, Runner } from "../../src/bun/run";
import { fileSecrets, platformSecrets, securityKeychain, type SecretStore } from "../../src/bun/secrets";
import { fileSettings, settingsFolder, settingsPath } from "../../src/bun/settings";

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
  test("the app's folder is the old app's, per system", () => {
    expect(settingsFolder("darwin", {}, "/Users/me")).toBe("/Users/me/Library/Application Support/operad-desktop");
    expect(settingsFolder("win32", { APPDATA: "C:\\Users\\me\\AppData\\Roaming" }, "C:\\Users\\me")).toEndWith("operad-desktop");
    expect(settingsFolder("win32", {}, "C:\\Users\\me")).toContain(join("AppData", "Roaming", "operad-desktop"));
    expect(settingsFolder("linux", {}, "/home/me")).toBe("/home/me/.config/operad-desktop");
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

  test("old app files in the folder are left alone and the app starts", async () => {
    const folder = mkdtempSync(join(tmpdir(), "desktop-settings-old-"));
    const oldSettings = `${JSON.stringify({
      address: "http://old.local:8765",
      guideDone: true,
      appearance: { appearance: "dark", theme: "arc", language: "zh-Hans" },
      sidebar: { collapsed: false, projectsOpen: false, openRepos: ["repo:old"] },
    }, null, 2)}\n`;
    const oldThemeSchema = "{\"$schema\":\"https://json-schema.org/draft/2020-12/schema\"}\n";
    const oldTheme = "{\"name\":\"old\",\"basedOn\":\"arc\"}\n";
    const oldOperad = "#!/bin/sh\necho old operad\n";
    const oldPi = "#!/bin/sh\necho old pi\n";
    writeFileSync(join(folder, "settings.json"), oldSettings);
    mkdirSync(join(folder, "themes"), { recursive: true });
    writeFileSync(join(folder, "themes", "theme.schema.json"), oldThemeSchema);
    writeFileSync(join(folder, "themes", "old.json"), oldTheme);
    mkdirSync(join(folder, "bin"), { recursive: true });
    writeFileSync(join(folder, "bin", "operad"), oldOperad);
    writeFileSync(join(folder, "bin", "pi"), oldPi);

    const path = settingsPath(folder);
    expect(path).toBe(join(folder, "desktop.json"));
    const settings = fileSettings(path);
    // The old app's address is in its own settings.json, not in this app's file.
    expect(settings.read()).toEqual({ kind: "local" });

    const tokens = new Map<string, string>();
    const secrets: SecretStore = {
      get: async (account) => tokens.get(account),
      set: async (account, secret) => void tokens.set(account, secret),
      delete: async (account) => void tokens.delete(account),
    };
    const connection = new Connection({
      settings,
      secrets,
      local: async () => ({ state: "running", url: "http://127.0.0.1:8766", token: "local-token" }),
      emit: () => undefined,
    });
    expect(await connection.start()).toEqual({ state: "running", kind: "local", url: "http://127.0.0.1:8766" });

    settings.write({ kind: "remote", address: "http://studio.local:8766" });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ address: "http://studio.local:8766" });
    await platformSecrets(folder, "linux").set("http://studio.local:8766", "operad_secret");
    expect(JSON.parse(readFileSync(join(folder, "tokens.json"), "utf8"))).toEqual({ "http://studio.local:8766": "operad_secret" });

    expect(readFileSync(join(folder, "settings.json"), "utf8")).toBe(oldSettings);
    expect(readFileSync(join(folder, "themes", "theme.schema.json"), "utf8")).toBe(oldThemeSchema);
    expect(readFileSync(join(folder, "themes", "old.json"), "utf8")).toBe(oldTheme);
    expect(readFileSync(join(folder, "bin", "operad"), "utf8")).toBe(oldOperad);
    expect(readFileSync(join(folder, "bin", "pi"), "utf8")).toBe(oldPi);
  });
});
