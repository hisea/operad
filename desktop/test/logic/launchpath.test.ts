// How the app runs `operad` from a packaged app with Finder's short PATH (src/logic/launchpath.ts).
import { expect, test } from "bun:test";
import { ENV_NOT_FOUND, operadCommand, runOperadWith, type Runner } from "../../src/logic/launchpath";

test("a packaged app runs operad through env with the PATH stored when it was packaged", () => {
  expect(operadCommand(["serve", "install"], "/opt/me/.bun/bin:/usr/bin:/bin")).toEqual({
    command: "/usr/bin/env",
    args: ["PATH=/opt/me/.bun/bin:/usr/bin:/bin", "operad", "serve", "install"],
  });
});

test("a relative or empty folder of the stored PATH is left out", () => {
  expect(operadCommand(["serve"], "rel:.::/opt/me/.bun/bin")).toEqual({ command: "/usr/bin/env", args: ["PATH=/opt/me/.bun/bin", "operad", "serve"] });
});

test("a run from source, with no stored PATH, runs operad on the host's PATH", () => {
  expect(operadCommand(["serve", "token"], undefined)).toEqual({ command: "operad", args: ["serve", "token"] });
  expect(operadCommand(["serve"], "rel:.")).toEqual({ command: "operad", args: ["serve"] });
});

interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

/** A runner that records its calls and answers with `answer`. */
function recording(answer: (command: string) => { code: number | null; stdout: string; stderr: string }): { run: Runner; calls: Call[] } {
  const calls: Call[] = [];
  const run: Runner = (command, args, options) => {
    calls.push({ command, args: [...args], cwd: options.cwd });
    return Promise.resolve(answer(command));
  };
  return { run, calls };
}

test("a packaged app runs env with the stored PATH, in the folder it is given, and returns operad's answer", async () => {
  const { run, calls } = recording(() => ({ code: 0, stdout: "token\n", stderr: "" }));
  expect(await runOperadWith(run, ["serve", "token"], "/opt/me/.operad", "/opt/me/.bun/bin:/usr/bin")).toEqual({ code: 0, stdout: "token\n", stderr: "" });
  expect(calls).toEqual([{ command: "/usr/bin/env", args: ["PATH=/opt/me/.bun/bin:/usr/bin", "operad", "serve", "token"], cwd: "/opt/me/.operad" }]);
});

test("operad not on the stored PATH (env exits 127) is not found; another exit is operad's own", async () => {
  const missing = recording(() => ({ code: ENV_NOT_FOUND, stdout: "", stderr: "env: operad: No such file or directory\n" }));
  expect(await runOperadWith(missing.run, ["serve"], "/opt/me", "/usr/bin:/bin")).toBeUndefined();
  const failed = recording(() => ({ code: 1, stdout: "", stderr: "no\n" }));
  expect(await runOperadWith(failed.run, ["serve"], "/opt/me", "/usr/bin:/bin")).toEqual({ code: 1, stdout: "", stderr: "no\n" });
});

test("a run from source runs operad by name: 127 is operad's own exit, and a missing operad (ENOENT) is not found", async () => {
  const exited = recording(() => ({ code: ENV_NOT_FOUND, stdout: "", stderr: "" }));
  expect(await runOperadWith(exited.run, ["serve"], "/opt/me", undefined)).toEqual({ code: ENV_NOT_FOUND, stdout: "", stderr: "" });
  expect(exited.calls).toEqual([{ command: "operad", args: ["serve"], cwd: "/opt/me" }]);
  const missing: Runner = () => Promise.reject(Object.assign(new Error("spawn operad ENOENT"), { code: "ENOENT" }));
  expect(await runOperadWith(missing, ["serve"], "/opt/me", undefined)).toBeUndefined();
  const broken: Runner = () => Promise.reject(new Error("timed out"));
  await expect(runOperadWith(broken, ["serve"], "/opt/me", undefined)).rejects.toThrow("timed out");
});
