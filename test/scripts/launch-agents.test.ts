import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LEFTOVER_PROCESS_EXIT, runTests } from "../../scripts/check.ts";
import {
  agentsLeftBy,
  loadedTestAgents,
  unloadOrphanAgents,
  unloadTestAgent,
  type Launchctl,
  type TestAgent,
} from "../../scripts/launch-agents.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

/** A launchd that holds these labels and their plist files, and records each call. */
function fakeLaunchd(loaded: Record<string, string>) {
  const calls: string[] = [];
  const launchctl: Launchctl = (args) => {
    calls.push(args.join(" "));
    if (args[0] === "list") {
      const rows = Object.keys(loaded).map((label) => `123\t0\t${label}`);
      return { code: 0, out: ["PID\tStatus\tLabel", ...rows, ""].join("\n") };
    }
    const plist = loaded[(args[1] ?? "").replace("gui/501/", "")];
    if (args[0] !== "print" || plist === undefined) return { code: 113, out: "Could not find service" };
    return { code: 0, out: `gui/501/x = {\n\tactive count = 1\n\tpath = ${plist}\n\tstate = running\n}\n` };
  };
  return { launchctl, calls };
}

const there = (folder: string) => (path: string) => path === folder;

describe("test LaunchAgents", () => {
  test("only io.operad.test.* labels are read, with the file each was loaded from", () => {
    const launchd = fakeLaunchd({
      "io.operad.server": "/home/agents/io.operad.server.plist",
      "io.operad.test.a": "/tmp/a/io.operad.test.a.plist",
    });
    expect(loadedTestAgents(launchd.launchctl, 501)).toEqual([
      { label: "io.operad.test.a", plist: "/tmp/a/io.operad.test.a.plist" },
    ]);
    expect(launchd.calls).toEqual(["list", "print gui/501/io.operad.test.a"]);
  });

  test("a launchd that cannot be listed is an error, not an empty list", () => {
    expect(() => loadedTestAgents(() => ({ code: 1, out: "no" }), 501)).toThrow("launchctl list failed: no");
  });

  test("a label outside the test prefix is never unloaded", () => {
    const launchd = fakeLaunchd({});
    expect(() => unloadTestAgent("io.operad.server", launchd.launchctl, 501)).toThrow("not a test agent");
    expect(launchd.calls).toEqual([]);
  });

  test("the sweep unloads an agent whose plist folder is gone, and no other", () => {
    const launchd = fakeLaunchd({
      "io.operad.test.gone": "/tmp/gone/io.operad.test.gone.plist",
      "io.operad.test.running": "/tmp/here/io.operad.test.running.plist",
    });
    expect(unloadOrphanAgents(launchd.launchctl, 501, there("/tmp/here"))).toEqual(["io.operad.test.gone"]);
    expect(launchd.calls.filter((call) => call.startsWith("bootout"))).toEqual(["bootout gui/501/io.operad.test.gone"]);
  });

  test("a run answers for agents from its scratch folder and for orphans, not another run's", () => {
    const agents: TestAgent[] = [
      { label: "mine", plist: "/tmp/run/files/x/mine.plist" },
      { label: "other", plist: "/tmp/run-other/other.plist" },
      { label: "orphan", plist: "/tmp/gone/orphan.plist" },
      { label: "unknown" },
    ];
    const left = agentsLeftBy(agents, "/tmp/run", (path) => path !== "/tmp/gone");
    expect(left.map((agent) => agent.label)).toEqual(["mine", "orphan", "unknown"]);
  });
});

/** A check whose serial step leaves what `agentIn` says is loaded from its scratch folder. */
async function checkWith(agentIn: (scratch: string) => string) {
  const root = await tempRoot();
  mkdirSync(join(root, "test", "heavy"), { recursive: true });
  writeFileSync(join(root, "test", "heavy", "serve-launchd.test.ts"), "");
  let plist = "";
  let errors = "";
  const result = await runTests({
    cwd: root,
    env: {},
    runStep: async (_step, context) => {
      plist = agentIn(realpathSync(context.env.TMPDIR ?? ""));
      mkdirSync(dirname(plist), { recursive: true });
      return { exitCode: 0, output: "" };
    },
    findAgents: () => [{ label: "io.operad.test.left", plist }],
    write: () => undefined,
    writeError: (text) => {
      errors += text;
    },
  });
  return { result, errors };
}

describe("the check and a LaunchAgent left loaded", () => {
  test("fails and names the label", async () => {
    const { result, errors } = await checkWith((scratch) => join(scratch, "files", "agents", "a.plist"));
    expect(result.exitCode).toBe(70);
    expect(result.exitCode).not.toBe(LEFTOVER_PROCESS_EXIT);
    expect(result.testsOnly).toBe(false);
    expect(errors).toContain("LaunchAgent still loaded after the tests: io.operad.test.left");
  });

  test("passes over an agent another running check loaded", async () => {
    const elsewhere = await tempRoot();
    const { result, errors } = await checkWith(() => join(elsewhere, "a.plist"));
    expect(result.exitCode).toBe(0);
    expect(errors).toBe("");
  });
});
