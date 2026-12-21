/**
 * oxlint's glibc build for linux-x64 (1.95.0) has BMI2 instructions in it, so
 * on a CPU older than Haswell (no AVX2, no BMI2) it dies with "Illegal
 * instruction" while it loads. The musl build of the same version has no such
 * instructions, and `bun install` puts it beside the glibc one. It asks for a
 * library named `libc.so`, which a glibc system does not have under that name,
 * so on such a CPU the lint runs it with a `libc.so` link to the system's
 * glibc, in a directory of its own that is removed afterwards. The rules and
 * the version are the same on every machine.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MUSL_BINDING = join(
  "node_modules",
  "@oxlint",
  "binding-linux-x64-musl",
  "oxlint.linux-x64-musl.node",
);

export interface Machine {
  readonly platform: string;
  readonly arch: string;
  /** The text of /proc/cpuinfo. */
  readonly cpuinfo: () => string;
  /** The text of /proc/self/maps, which names the glibc this process loaded. */
  readonly maps: () => string;
  readonly tmp: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export function thisMachine(): Machine {
  return {
    platform: process.platform,
    arch: process.arch,
    cpuinfo: () => readFileSync("/proc/cpuinfo", "utf8"),
    maps: () => readFileSync("/proc/self/maps", "utf8"),
    tmp: tmpdir(),
    env: process.env,
  };
}

function lacksNewInstructions(cpuinfo: string): boolean {
  const flags = new Set(/^flags\s*:(.*)$/m.exec(cpuinfo)?.[1]?.trim().split(/\s+/));
  return !flags.has("avx2") || !flags.has("bmi2");
}

/**
 * Calls `run` with the environment oxlint needs on this machine: nothing to add
 * on most, the musl build on an old x64 CPU under glibc.
 */
export function withOxlintEnv<T>(
  root: string,
  machine: Machine,
  run: (env: Record<string, string>) => T,
): T {
  if (machine.platform !== "linux" || machine.arch !== "x64") return run({});
  if (!lacksNewInstructions(machine.cpuinfo())) return run({});
  // A musl system maps no libc.so.6, and oxlint picks the musl build there itself.
  const libc = /(\/\S*\/libc\.so\.6)$/m.exec(machine.maps())?.[1];
  if (libc === undefined) return run({});
  const binding = join(root, MUSL_BINDING);
  // Without it oxlint would crash on the glibc build with no word of why.
  if (!existsSync(binding)) {
    throw new Error(`lint: this CPU needs oxlint's musl build, and ${MUSL_BINDING} is missing`);
  }
  const shim = mkdtempSync(join(machine.tmp, "oxlint-libc-"));
  try {
    symlinkSync(libc, join(shim, "libc.so"));
    console.log("lint: this CPU has no AVX2 or BMI2, so oxlint runs its musl build");
    const before = machine.env["LD_LIBRARY_PATH"];
    return run({
      NAPI_RS_NATIVE_LIBRARY_PATH: binding,
      LD_LIBRARY_PATH: before === undefined || before === "" ? shim : `${shim}:${before}`,
    });
  } finally {
    rmSync(shim, { recursive: true, force: true });
  }
}
