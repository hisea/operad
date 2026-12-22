import { describe, expect, test } from "bun:test";
import {
  BUN_SCRIPT_FLAGS,
  findProgram,
  findProgramPath,
  isCommandPath,
  realCommandHost,
  parseShimProgram,
  programBehindShim,
  WINDOWS_PATHEXT_DEFAULT,
  type CommandHost,
} from "../../src/platform/index.ts";

function host(options: {
  readonly platform?: NodeJS.Platform;
  readonly path?: string;
  readonly files?: readonly string[];
  readonly text?: Readonly<Record<string, string>>;
  readonly env?: Readonly<Record<string, string | undefined>>;
} = {}): CommandHost {
  const platform = options.platform ?? process.platform;
  const files = new Set(
    (options.files ?? []).map((path) => (platform === "win32" ? path.toLowerCase() : path)),
  );
  const texts = new Map(
    Object.entries(options.text ?? {}).map(([path, text]) => [
      platform === "win32" ? path.toLowerCase() : path,
      text,
    ]),
  );
  const key = (path: string): string => (platform === "win32" ? path.toLowerCase() : path);
  return {
    platform,
    path: options.path ?? "",
    cwd: "C:\\work",
    env: options.env ?? {},
    scriptRunner: "C:\\bun\\bun.exe",
    exists: (path) => files.has(key(path)),
    executable: (path) => files.has(key(path)),
    read: (path) => texts.get(key(path)),
  };
}

describe("finding a command", () => {
  test("a Windows path may use a backslash and gets PATHEXT when it has no extension", () => {
    const files = ["C:\\tools\\agent.EXE"];
    const found = findProgram("C:\\tools\\agent", {
      host: host({ platform: "win32", files }),
    });
    expect(found).toEqual({ path: "C:\\tools\\agent.EXE", argv: ["C:\\tools\\agent.EXE"] });
    expect(isCommandPath("C:\\tools\\agent", "win32")).toBe(true);
    expect(isCommandPath("tools/agent", "win32")).toBe(true);
    expect(isCommandPath("agent", "win32")).toBe(false);
  });

  test("a name on PATH is tried with each PATHEXT extension, in order", () => {
    const found = findProgram("agent", {
      host: host({
        platform: "win32",
        path: "C:\\empty;C:\\bin",
        files: ["C:\\bin\\agent.EXE", "C:\\bin\\agent.CMD"],
        env: { PATHEXT: ".COM;.EXE;.BAT;.CMD" },
      }),
    });
    expect(found?.path).toBe("C:\\bin\\agent.EXE");
  });

  test("without PATHEXT Windows' usual extensions are tried", () => {
    const found = findProgram("agent", {
      host: host({
        platform: "win32",
        path: "C:\\bin",
        files: ["C:\\bin\\agent.EXE"],
      }),
    });
    expect(found?.path).toBe("C:\\bin\\agent.EXE");
    expect(WINDOWS_PATHEXT_DEFAULT).toContain(".CMD");
  });

  test.each([
    {
      names: "a script entry with the interpreter before it",
      text: '"C:\\Program Files\\bun\\bun.exe" "%~dp0\\agent.js" %*',
      env: {},
      path: "C:\\tools\\agent.js",
      argv: ["C:\\Program Files\\bun\\bun.exe", "C:\\tools\\agent.js"],
    },
    {
      names: "only an executable",
      text: '"C:\\Program Files\\Tool\\tool.exe" %*',
      env: {},
      path: "C:\\Program Files\\Tool\\tool.exe",
      argv: ["C:\\Program Files\\Tool\\tool.exe"],
    },
    {
      names: "a variable of the environment it runs in",
      text: '"%TOOLS%\\agent.exe" %*',
      env: { TOOLS: "C:\\tools" },
      path: "C:\\tools\\agent.exe",
      argv: ["C:\\tools\\agent.exe"],
    },
    {
      // A variable that is not in the environment names no file.
      names: "a variable that is not set",
      text: '"%MISSING%\\agent.exe" %*',
      env: {},
      path: "\\agent.exe",
      argv: ["\\agent.exe"],
    },
  ])("a shim's text that names $names is read so", ({ text, env, path, argv }) => {
    expect(parseShimProgram(text, "C:\\tools", env)).toEqual({ path, argv });
  });

  const SHIM = "C:\\bin\\agent.cmd";
  const SCRIPT = "C:\\bin\\node_modules\\agent\\cli.js";
  const NATIVE = "C:\\Program Files\\Tool\\tool.exe";
  /** The shim npm writes. */
  const NPM_SHIM = [
    "@ECHO off",
    "SETLOCAL",
    'SET "dp0=%~dp0"',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ") ELSE (",
    '  SET "_prog=node"',
    ")",
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\agent\\cli.js" %*',
  ].join("\r\n");

  interface Shim {
    readonly name: string;
    readonly text: string;
    /** The files there are beside the shim. */
    readonly files: readonly string[];
    readonly pathext?: string;
    /** Nothing when the shim is not a program. */
    readonly found: { readonly path: string; readonly argv: readonly string[] } | undefined;
  }

  const shims: readonly Shim[] = [
    {
      name: "an npm .cmd shim is followed to the script entry it starts, never run itself",
      text: NPM_SHIM,
      files: [SCRIPT, "C:\\bin\\node.exe"],
      pathext: ".COM;.EXE;.BAT;.CMD",
      found: { path: SCRIPT, argv: ["C:\\bin\\node.exe", SCRIPT] },
    },
    {
      name: "a shim's node.exe is used only when that file exists",
      text: NPM_SHIM,
      files: [SCRIPT],
      pathext: ".COM;.EXE;.BAT;.CMD",
      found: { path: SCRIPT, argv: ["C:\\bun\\bun.exe", ...BUN_SCRIPT_FLAGS, SCRIPT] },
    },
    {
      name: "a shim that names Bun itself gets the flags node files need",
      text: '"C:\\bun\\bun.exe" "%~dp0\\agent.js" %*',
      files: ["C:\\bin\\agent.js", "C:\\bun\\bun.exe"],
      pathext: ".CMD",
      found: { path: "C:\\bin\\agent.js", argv: ["C:\\bun\\bun.exe", ...BUN_SCRIPT_FLAGS, "C:\\bin\\agent.js"] },
    },
    {
      name: "a .cmd shim to a native program is followed to that program",
      text: `"${NATIVE}" %*`,
      files: [NATIVE],
      found: { path: NATIVE, argv: [NATIVE] },
    },
    {
      name: "a shim that names no program that exists is not a program",
      text: '"C:\\missing\\tool.exe" %*',
      files: [],
      found: undefined,
    },
    {
      name: "a shim whose script target is missing does not fall back to node.exe",
      text: '@ECHO off\r\n"%dp0%\\node.exe" "%~dp0%\\missing.js" %*\r\n',
      files: ["C:\\bin\\node.exe"],
      pathext: ".CMD",
      found: undefined,
    },
  ];

  test.each([...shims])("$name", ({ text, files, pathext, found }) => {
    const windows = host({
      platform: "win32",
      path: "C:\\bin",
      files: [SHIM, ...files],
      text: { [SHIM]: text },
      env: pathext === undefined ? {} : { PATHEXT: pathext },
    });
    const program = findProgram("agent", { host: windows });
    expect(program).toEqual(found === undefined ? undefined : { path: found.path, argv: [...found.argv] });
    if (found === undefined) expect(programBehindShim(SHIM, windows)).toBeUndefined();
  });

  test("a script given as a path runs on Bun on Windows", () => {
    const script = "C:\\tools\\agent.js";
    const found = findProgram(script, {
      host: host({ platform: "win32", files: [script] }),
    });
    expect(found).toEqual({
      path: script,
      argv: ["C:\\bun\\bun.exe", ...BUN_SCRIPT_FLAGS, script],
    });
    expect(findProgramPath(script, { host: host({ platform: "win32", files: [script] }) })).toBe(script);
  });

  test.each([
    { given: "Windows, Path", platform: "win32" as const, env: { Path: "C:\\bin" }, path: "C:\\bin" },
    { given: "macOS, Path and PATH", platform: "darwin" as const, env: { Path: "/wrong", PATH: "/right" }, path: "/right" },
    { given: "macOS, only Path", platform: "darwin" as const, env: { Path: "/wrong" }, path: "" },
  ])("the PATH variable is matched without case on Windows only: $given", ({ platform, env, path }) => {
    expect(realCommandHost({ platform, env }).path).toBe(path);
  });

  test("a POSIX name and path are found as before", () => {
    const found = findProgram("agent", {
      host: host({
        platform: "darwin",
        path: "/usr/bin:/opt/bin",
        files: ["/opt/bin/agent"],
      }),
    });
    expect(found).toEqual({ path: "/opt/bin/agent", argv: ["/opt/bin/agent"] });
    const alone = host({ platform: "darwin", path: "/right", files: ["/right/tool"] });
    expect(findProgram("tool", { host: alone })?.path).toBe("/right/tool");
  });
});
