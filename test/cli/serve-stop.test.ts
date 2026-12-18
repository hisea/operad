import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  main,
  SERVE_STOP_BOUND_MS,
  SERVE_STOP_GRACE_MS,
  SERVE_STOP_NOTICE_MS,
  SERVE_STOP_POLL_MS,
  type CliIo,
} from "../../src/cli/main.ts";
import { DRAIN_GRACE_MS } from "../../src/platform/process-group.ts";
import {
  readServeStopping,
  serveStoppingPath,
  writeServeStopping,
} from "../../src/cli/serve.ts";
import type { ServiceHost } from "../../src/cli/service.ts";
import { manualClock } from "../manual-clock.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const FIXTURE = join(import.meta.dir, "../fixtures/slow-serve.ts");

/** Reads newline-delimited status lines from a fixture's stdout pipe without FSEvents stalls. */
function lineReader(stream: ReadableStream<Uint8Array>): (expected: string) => Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const lines: string[] = [];
  return async (prefix: string): Promise<string> => {
    for (;;) {
      const index = lines.findIndex((line) => line.startsWith(prefix));
      if (index >= 0) {
        const matched = lines.splice(index, 1)[0];
        if (matched !== undefined) return matched;
      }
      const chunk = await reader.read();
      if (chunk.done) throw new Error(`fixture closed stdout before "${prefix}"`);
      buffer += decoder.decode(chunk.value, { stream: true });
      for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
        lines.push(buffer.slice(0, nl).trim());
        buffer = buffer.slice(nl + 1);
      }
    }
  };
}

interface Output {
  readonly io: CliIo;
  text(): string;
  errors(): string;
}

function capture(): Output {
  let out = "";
  let err = "";
  return {
    io: {
      write: (text) => {
        out += text;
      },
      error: (text) => {
        err += text;
      },
    },
    text: () => out,
    errors: () => err,
  };
}

const host: ServiceHost = {
  platform: "linux",
  uid: 1,
  userHome: "/nowhere",
  run: () => Promise.resolve({ code: 1, out: "" }),
  write: () => undefined,
  remove: () => undefined,
  exists: () => false,
};

function serviceHost(options: {
  readonly installed: boolean;
  readonly run: ServiceHost["run"];
}): ServiceHost {
  return {
    platform: "linux",
    uid: 1,
    userHome: "/nowhere",
    run: options.run,
    write: () => undefined,
    remove: () => undefined,
    exists: () => options.installed,
  };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

function writeRun(home: string, pid: number): void {
  writeFileSync(
    join(home, "serve.json"),
    JSON.stringify({ pid, port: 0, url: "http://127.0.0.1:1/mcp" }),
  );
}

describe("serve stop", () => {
  test("waits for a fake server that takes a while to exit, says once that it is stopping, then succeeds", async () => {
    const home = await tempRoot();
    const pid = 4242;
    writeRun(home, pid);
    const clock = manualClock();
    let alive = true;
    let signalled = 0;
    const output = capture();
    let settled = false;
    const stopping = main(["serve", "stop"], {}, {
      home,
      port: 0,
      io: output.io,
      clock,
      host,
      platform: "linux",
      alive: () => alive,
      signal: (target, signal) => {
        expect(target).toBe(pid);
        expect(signal).toBe("SIGTERM");
        signalled += 1;
      },
    }).then((code) => {
      settled = true;
      return code;
    });

    await clock.when(() => clock.pending > 0);
    expect(signalled).toBe(1);
    expect(existsSync(serveStoppingPath(home))).toBe(true);

    clock.advance(SERVE_STOP_POLL_MS);
    await settle();
    clock.advance(SERVE_STOP_POLL_MS);
    await settle();
    expect(settled).toBe(false);
    expect(output.text()).toBe("");
    expect(output.errors()).toBe("");

    clock.advance(SERVE_STOP_NOTICE_MS);
    await settle();
    expect(output.text().split("is stopping; waiting for it to exit")).toHaveLength(2);
    expect(settled).toBe(false);

    clock.advance(SERVE_STOP_POLL_MS);
    await settle();
    expect(output.text().split("is stopping; waiting for it to exit")).toHaveLength(2);
    expect(settled).toBe(false);

    alive = false;
    clock.advance(SERVE_STOP_POLL_MS);
    expect(await stopping).toBe(0);
    expect(output.text()).toBe(
      `the server (pid ${pid}) is stopping; waiting for it to exit\nstopped\n`,
    );
    expect(output.errors()).not.toContain("did not stop");
    expect(existsSync(serveStoppingPath(home))).toBe(false);
    expect(clock.pending).toBe(0);
  });

  test("a fake server that never exits gets the bounded message that it is still stopping", async () => {
    expect(SERVE_STOP_BOUND_MS).toBe(SERVE_STOP_GRACE_MS + DRAIN_GRACE_MS);
    expect(SERVE_STOP_BOUND_MS).toBeLessThan(1_800_000);
    const home = await tempRoot();
    const pid = 5151;
    writeRun(home, pid);
    const clock = manualClock();
    const output = capture();
    const stopping = main(["serve", "stop"], {}, {
      home,
      port: 0,
      io: output.io,
      clock,
      host,
      platform: "linux",
      alive: () => true,
      signal: () => undefined,
    });

    await clock.when(() => clock.pending > 0);
    clock.advance(SERVE_STOP_NOTICE_MS);
    await settle();
    expect(output.text()).toContain(
      `the server (pid ${pid}) is stopping; waiting for it to exit`,
    );

    clock.advance(SERVE_STOP_BOUND_MS);
    expect(await stopping).toBe(1);
    expect(output.text()).not.toContain("stopped\n");
    expect(output.errors()).toContain(
      `operad: the server (pid ${pid}) is still stopping; waiting for it to exit`,
    );
    expect(output.errors()).not.toContain("did not stop");
    expect(output.text().split(`the server (pid ${pid}) is stopping; waiting`)).toHaveLength(2);
    expect(existsSync(serveStoppingPath(home))).toBe(true);
    expect(clock.pending).toBe(0);
  });

  test("a real child process that stops slowly is waited for, and a start beside it says it is stopping", async () => {
    const home = await tempRoot();
    const ready = join(home, "ready");
    const stoppingPath = join(home, "stopping");
    const child = Bun.spawn({
      cmd: [process.execPath, FIXTURE, home, ready, stoppingPath],
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    const nextLine = lineReader(child.stdout);
    try {
      await nextLine("ready ");
      expect(Number(readFileSync(ready, "utf8"))).toBe(child.pid);

      const clock = manualClock();
      const stopOutput = capture();
      let stopSettled = false;
      const stop = main(["serve", "stop"], {}, {
        home,
        port: 0,
        io: stopOutput.io,
        clock,
        host,
      }).then((code) => {
        stopSettled = true;
        return code;
      });
      await nextLine("stopping ");
      await clock.when(() => clock.pending > 0);
      await settle();
      expect(stopSettled).toBe(false);
      expect(stopOutput.text()).toBe("");

      const startOutput = capture();
      expect(
        await main(["serve"], {}, {
          home,
          port: 0,
          io: startOutput.io,
          host,
        }),
      ).toBe(1);
      expect(startOutput.errors()).toContain("still stopping");
      expect(startOutput.errors()).not.toContain("already runs");

      clock.advance(SERVE_STOP_POLL_MS);
      await settle();
      expect(stopSettled).toBe(false);
      expect(stopOutput.text()).toBe("");

      child.stdin.write("release\n");
      await child.stdin.end();
      expect(await child.exited).toBe(0);
      expect(stopSettled).toBe(false);
      clock.advance(SERVE_STOP_POLL_MS);
      expect(await stop).toBe(0);
      expect(stopOutput.text()).toBe("stopped\n");
      expect(stopOutput.errors()).not.toContain("did not stop");
      expect(existsSync(serveStoppingPath(home))).toBe(false);
      expect(clock.pending).toBe(0);
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  });

  test("the stopping marker is cleared when stopping the service fails", async () => {
    const home = await tempRoot();
    const pid = 6001;
    writeRun(home, pid);
    writeServeStopping(home, pid);
    const output = capture();
    const failed = serviceHost({
      installed: true,
      run: (command) => {
        if (command.includes("is-active")) {
          return Promise.resolve({ code: 3, out: "inactive\n" });
        }
        if (command.includes("stop")) {
          return Promise.resolve({ code: 1, out: "no bus\n" });
        }
        return Promise.resolve({ code: 0, out: "" });
      },
    });
    expect(
      await main(["serve", "stop"], {}, {
        home,
        port: 0,
        io: output.io,
        host: failed,
        platform: "linux",
        alive: () => true,
        signal: () => undefined,
      }),
    ).toBe(1);
    expect(output.errors()).toContain("no bus");
    expect(readServeStopping(home)).toBeUndefined();
    expect(existsSync(serveStoppingPath(home))).toBe(false);
  });

  test("the stopping marker is cleared when sending the stop signal fails", async () => {
    const home = await tempRoot();
    const pid = 6101;
    writeRun(home, pid);
    writeServeStopping(home, pid);
    const output = capture();
    expect(
      await main(["serve", "stop"], {}, {
        home,
        port: 0,
        io: output.io,
        host,
        platform: "linux",
        alive: () => true,
        signal: () => {
          throw new Error("the signal could not be sent");
        },
      }),
    ).toBe(1);
    expect(output.errors()).toContain("the signal could not be sent");
    expect(readServeStopping(home)).toBeUndefined();
    expect(existsSync(serveStoppingPath(home))).toBe(false);
  });

  test("the bound is the stop grace plus draining, not a project's command timeout", async () => {
    const home = await tempRoot();
    const project = join(home, "repo");
    mkdirSync(join(project, ".operad"), { recursive: true });
    writeFileSync(
      join(home, "projects.json"),
      JSON.stringify({ projects: { p: { path: project } } }),
    );
    writeFileSync(
      join(project, ".operad", "project.json"),
      JSON.stringify({ commandTimeoutSecs: 3_600 }),
    );
    const pid = 7001;
    writeRun(home, pid);
    const clock = manualClock();
    const output = capture();
    let settled = false;
    const stopping = main(["serve", "stop"], {}, {
      home,
      port: 0,
      io: output.io,
      clock,
      host,
      platform: "linux",
      alive: () => true,
      signal: () => undefined,
    }).then((code) => {
      settled = true;
      return code;
    });

    await clock.when(() => clock.pending > 0);
    clock.advance(SERVE_STOP_BOUND_MS);
    expect(await stopping).toBe(1);
    expect(settled).toBe(true);
    expect(output.errors()).toContain("still stopping");
    expect(clock.pending).toBe(0);
  });

  test("a stop that sent no signal leaves no stopping marker, so the next serve says the server runs", async () => {
    const home = await tempRoot();
    const ready = join(home, "ready");
    const stoppingPath = join(home, "stopping");
    const child = Bun.spawn({
      cmd: [process.execPath, FIXTURE, home, ready, stoppingPath],
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    const nextLine = lineReader(child.stdout);
    try {
      await nextLine("ready ");
      let markerAtSignal: boolean | undefined;
      const stopOutput = capture();
      expect(
        await main(["serve", "stop"], {}, {
          home,
          port: 0,
          io: stopOutput.io,
          host,
          platform: "linux",
          signal: () => {
            markerAtSignal = existsSync(serveStoppingPath(home));
            throw new Error("the stop never sent its signal");
          },
        }),
      ).toBe(1);
      expect(markerAtSignal).toBe(false);
      expect(stopOutput.errors()).toContain("the stop never sent its signal");
      expect(existsSync(serveStoppingPath(home))).toBe(false);

      const startOutput = capture();
      expect(
        await main(["serve"], {}, {
          home,
          port: 0,
          io: startOutput.io,
          host,
        }),
      ).toBe(1);
      expect(startOutput.errors()).toContain("already runs");
      expect(startOutput.errors()).not.toContain("still stopping");

      child.stdin.write("release\n");
      await child.stdin.end();
      expect(await child.exited).toBe(0);
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  });
});
