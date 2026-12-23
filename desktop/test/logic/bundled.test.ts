// The server a release build carries, as the app reaches it (src/logic/bundled.ts).
import { expect, test } from "bun:test";
import { prepareWith, readProgram, runProgramWith } from "../../src/logic/bundled";
import type { Runner } from "../../src/logic/launchpath";

const RESOURCES = "/Applications/my operad.app/Contents/Resources";
const SERVER = `${RESOURCES}/server`;
const PROGRAM = { bun: "/c/1.0.1/bun", script: "/c/1.0.1/bin/operad.ts", service: "none", restarted: false } as const;
const FLAGS = ["--no-env-file", "--config=/dev/null"];

function runner(answer: { code: number; stdout?: string; stderr?: string }): { run: Runner; ran: string[][] } {
  const ran: string[][] = [];
  return {
    ran,
    run: (command, args) => {
      ran.push([command, ...args]);
      return Promise.resolve({ code: answer.code, stdout: answer.stdout ?? "", stderr: answer.stderr ?? "" });
    },
  };
}

test("the installer is run with the bundled Bun through env, and its line is the program", async () => {
  const w = runner({ code: 0, stdout: `${JSON.stringify(PROGRAM)}\n` });
  expect(await prepareWith(w.run, RESOURCES, "/h")).toEqual({ state: "ready", program: PROGRAM });
  const ran = ["/usr/bin/env", `${SERVER}/bun`, ...FLAGS, `${SERVER}/src/cli/app-server.ts`, "--from", SERVER];
  expect(w.ran).toEqual([ran]);
});

test("no bundle, or a bundle with no Bun, carries no server; an installer that fails says why", async () => {
  const none = runner({ code: 0 });
  expect(await prepareWith(none.run, "", "/h")).toEqual({ state: "none" });
  expect(none.ran).toEqual([]);
  expect(await prepareWith(runner({ code: 127 }).run, RESOURCES, "/h")).toEqual({ state: "none" });
  expect(await prepareWith(runner({ code: 1, stderr: "no room left" }).run, RESOURCES, "/h")).toEqual({
    state: "failed",
    result: { code: 1, stdout: "", stderr: "no room left" },
  });
});

test("a line that is not the installer's is no program", () => {
  expect(readProgram("t-local\n")).toBeUndefined();
  expect(readProgram(JSON.stringify({ ...PROGRAM, bun: "bun" }))).toBeUndefined();
  expect(readProgram(JSON.stringify({ ...PROGRAM, service: "mine" }))).toBeUndefined();
  expect(readProgram(JSON.stringify(PROGRAM))).toEqual(PROGRAM);
});

test("commands run with the copy's Bun and script", async () => {
  const w = runner({ code: 0, stdout: "t\n" });
  expect(await runProgramWith(w.run, PROGRAM, ["serve", "token"], "/h")).toEqual({ code: 0, stdout: "t\n", stderr: "" });
  const ran = ["/usr/bin/env", PROGRAM.bun, ...FLAGS, PROGRAM.script, "serve", "token"];
  expect(w.ran).toEqual([ran]);
});
