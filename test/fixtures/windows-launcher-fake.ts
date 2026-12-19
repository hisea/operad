/**
 * A stand-in for the Windows launcher, for a test on a system without
 * kernel32. It speaks the same `ready` and `end <status>` control lines and
 * stays alive after the program ends, as the real launcher does.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, openSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const [name = "", mode = "line", ownerText = "", noticePath = "", ...rest] = argv;
const owner = /^\d+$/.test(ownerText) ? Number(ownerText) : 0;
const fallback = rest[0] === "fallback";
const payload = fallback ? rest.slice(1) : rest;
const record = process.env.FAKE_LAUNCHER_RECORD;
if (record !== undefined) writeFileSync(record, JSON.stringify({ mode, payload }));

function stay(): void {
  setInterval(() => undefined, 60_000);
}

let running: ChildProcess | undefined;

function ownerAlive(): boolean {
  if (owner <= 1) return true;
  try {
    process.kill(owner, 0);
    return true;
  } catch {
    return false;
  }
}

function folderGone(): boolean {
  try {
    return !existsSync(process.cwd());
  } catch {
    return true;
  }
}

setInterval(() => {
  if (ownerAlive() && !folderGone()) return;
  try {
    running?.kill("SIGKILL");
  } catch {
    // The program already ended.
  }
  process.exit(0);
}, 100);

/** A named job that could not be joined says so before the program starts. */
function joinNotice(): void {
  if (name === "" || process.env.FAKE_LAUNCHER_FALLBACK !== "1") return;
  if (mode === "plain") {
    if (noticePath !== "") writeFileSync(noticePath, "fallback\n");
    return;
  }
  process.stderr.write("fallback\n");
}

if (mode === "line") {
  const [shell = "/bin/sh", line = "true"] = payload;
  joinNotice();
  process.stderr.write("ready\n");
  const child = spawn(shell, ["-c", line], {
    stdio: ["ignore", "inherit", 1],
    windowsHide: true,
  });
  running = child;
  child.once("exit", (code) => {
    process.stderr.write(`end ${code ?? 1}\n`);
    stay();
  });
  child.once("error", () => {
    process.stderr.write("end 127\n");
    stay();
  });
} else if (mode === "harness") {
  const [errorPath = "", program = "", ...args] = payload;
  joinNotice();
  process.stderr.write("ready\n");
  const errorFile = openSync(errorPath, "w");
  let child: ChildProcess;
  try {
    child = spawn(program, args, {
      stdio: ["inherit", "inherit", errorFile],
      windowsHide: true,
    });
  } finally {
    closeSync(errorFile);
  }
  running = child;
  child.once("exit", (code) => {
    process.stderr.write(`end ${code ?? 1}\n`);
    stay();
  });
  child.once("error", () => {
    process.stderr.write("end 127\n");
    stay();
  });
} else if (mode === "plain") {
  const [program = "", ...args] = payload;
  joinNotice();
  const child = spawn(program, args, {
    stdio: ["inherit", "inherit", "inherit"],
    windowsHide: true,
  });
  running = child;
  child.once("exit", (code) => process.exit(code ?? 1));
  child.once("error", () => process.exit(127));
} else {
  process.stderr.write("end 2\n");
  stay();
}
