import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MUSL_BINDING, withOxlintEnv, type Machine } from "../../scripts/lint-native.ts";

const OLD = "processor\t: 0\nflags\t\t: fpu sse4_2 popcnt avx\nbugs\t\t: avx2 bmi2\n";
const NEW = "processor\t: 0\nflags\t\t: fpu sse4_2 popcnt avx avx2 bmi1 bmi2\n";
const LIBC = "/lib/x86_64-linux-gnu/libc.so.6";
const MAPS = `7f00-7f01 r-xp 00000000 08:01 12 ${LIBC}\n`;

let root = "";
let tmp = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lint-native-"));
  tmp = join(root, "tmp");
  mkdirSync(tmp);
  mkdirSync(dirname(join(root, MUSL_BINDING)), { recursive: true });
  writeFileSync(join(root, MUSL_BINDING), "");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function machine(over: Partial<Machine> = {}): Machine {
  return {
    platform: "linux",
    arch: "x64",
    cpuinfo: () => OLD,
    maps: () => MAPS,
    tmp,
    env: {},
    ...over,
  };
}

function envOn(over: Partial<Machine> = {}): Record<string, string> {
  return withOxlintEnv(root, machine(over), (env) => env);
}

test("an old x64 CPU under glibc runs the musl build with a libc.so link, then removes it", () => {
  const seen = withOxlintEnv(root, machine(), (env) => ({
    binding: env["NAPI_RS_NATIVE_LIBRARY_PATH"],
    link: readlinkSync(join(env["LD_LIBRARY_PATH"] ?? "", "libc.so")),
  }));
  expect(seen).toEqual({ binding: join(root, MUSL_BINDING), link: LIBC });
  expect(readdirSync(tmp)).toEqual([]);
});

test("the library path that was set stays behind the link's directory", () => {
  const env = envOn({ env: { LD_LIBRARY_PATH: "/opt/lib" } });
  expect(env["LD_LIBRARY_PATH"]?.startsWith(join(tmp, "oxlint-libc-"))).toBe(true);
  expect(env["LD_LIBRARY_PATH"]?.endsWith(":/opt/lib")).toBe(true);
});

test("a CPU with only one of AVX2 and BMI2 is old", () => {
  for (const flag of ["avx2", "bmi2"]) {
    const env = envOn({ cpuinfo: () => `flags\t: avx ${flag}\n` });
    expect(env["NAPI_RS_NATIVE_LIBRARY_PATH"]).toBe(join(root, MUSL_BINDING));
  }
});

test("every other machine runs oxlint as installed", () => {
  expect(envOn({ cpuinfo: () => NEW })).toEqual({});
  expect(envOn({ platform: "darwin" })).toEqual({});
  expect(envOn({ arch: "arm64" })).toEqual({});
  const musl = "7f00-7f01 r-xp 00000000 08:01 12 /lib/ld-musl-x86_64.so.1\n";
  expect(envOn({ maps: () => musl })).toEqual({});
});

test("a missing musl build fails in words instead of crashing", () => {
  rmSync(join(root, MUSL_BINDING));
  expect(() => envOn()).toThrow("binding-linux-x64-musl");
});
