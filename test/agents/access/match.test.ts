import { expect, test } from "bun:test";
import {
  ACCESS_LEVELS,
  findGrant,
  isAccessLevel,
  isReadOnlyCommand,
  match,
  readProfile,
  withAccessLevel,
  withDefaultAccess,
  type AccessProfile,
} from "../../../src/agents/access/index.ts";

const HOME = "/home/u";
const CWD = "/work/project";

type Verdict = ReturnType<typeof match>;
type Want = Readonly<Record<string, unknown>>;

const ALLOW: Want = { allow: true };
/** Not run as it is: refused, or asked about. */
const REFUSE: Want = { allow: false };
/** Refused outright: nobody is asked. */
const DENY: Want = { allow: false, ask: undefined };
const ASK: Want = { allow: false, ask: true };
const says = (text: string): Want => ({ reason: expect.stringContaining(text) });

/** Holds one verdict against what is wanted; an allow is the whole verdict, anything else its named fields. */
function judged(subject: unknown, verdict: Verdict, want: Want): void {
  const seen = verdict.allow ? verdict : { ask: undefined, ...verdict };
  if (want["allow"] === true) expect([subject, seen]).toEqual([subject, want]);
  else expect([subject, seen]).toMatchObject([subject, want]);
}

function call(tool: string, input: Record<string, unknown>, cwd = CWD) {
  return { tool, input, cwd };
}

function on(profile: AccessProfile, tool: string, input: Record<string, unknown>, cwd = CWD): Verdict {
  return match(profile, call(tool, input, cwd), { home: HOME });
}

function bash(profile: AccessProfile, command: string): Verdict {
  return on(profile, "bash", { command });
}

function read(profile: AccessProfile, path: string, tool = "read"): Verdict {
  return on(profile, tool, { path });
}

function write(profile: AccessProfile, path: string, tool = "write"): Verdict {
  return on(profile, tool, { path });
}

/** Every command gets the same verdict under the profile. */
function commands(profile: AccessProfile, want: Want, ...list: readonly string[]): void {
  for (const command of list) judged(command, bash(profile, command), want);
}

/** Every path gets the same verdict for the tool under the profile. */
function paths(profile: AccessProfile, tool: string, want: Want, ...list: readonly string[]): void {
  for (const path of list) judged([tool, path], on(profile, tool, { path }), want);
}

const COMMANDS: AccessProfile = {
  denyCommands: ["sudo", "rm -rf /", "git push --force*", "git push --delete", "curl … | sh", "mkfs"],
};
const PATHS: AccessProfile = { denyPaths: ["~/.ssh", "/etc/secret", ".git/config"] };
const MKFS: AccessProfile = { denyCommands: ["mkfs"] };

test("an allowed call is allowed", () => {
  commands({ ...COMMANDS, ...PATHS }, ALLOW, "ls -la && git status | head");
  paths(PATHS, "read", ALLOW, "src/a.ts");
  expect(match(PATHS, call("other", { path: "~/.ssh/x" }))).toEqual({ allow: true });
});

test("an empty profile allows everything, inline code included", () => {
  commands({}, ALLOW, "bash -c 'rm -rf /' && echo $(whoami)");
  commands({ denyCommands: [] }, ALLOW, "node -e 1");
});

// -- splitting ---------------------------------------------------------------

for (const operator of ["&&", "||", ";", "|", "|&", "&", "\n"]) {
  test(`split operator ${JSON.stringify(operator)} reaches the part after it`, () => {
    commands(COMMANDS, { ...DENY, reason: 'part "sudo ls" is refused by denyCommands rule "sudo"' }, `echo hi ${operator} sudo ls`);
  });
}

test("parentheses separate parts", () => {
  commands(COMMANDS, { ...DENY, ...says('rule "sudo"') }, "(sudo ls)");
});

test("an operator inside quotes or after a backslash does not split", () => {
  commands(COMMANDS, ALLOW, "echo 'a; sudo ls'", 'echo "a && sudo ls"', "echo a\\; sudo ls", "echo a\\\nsudo ls");
});

test("a quoted operator-looking word does not hide a real command, and 2>&1 is no operator", () => {
  commands(COMMANDS, { ...DENY, ...says('rule "sudo"') }, "echo '&&'; sudo ls");
  commands(COMMANDS, ALLOW, "ls nope 2>&1 | head");
});

test("an unterminated quote runs to the end", () => {
  commands(COMMANDS, ALLOW, "echo 'sudo ls");
});

// -- rules -------------------------------------------------------------------

test("the command name is whole and without its directory", () => {
  commands(COMMANDS, { ...DENY, ...says('rule "sudo"') }, "/usr/bin/sudo ls");
  commands(COMMANDS, ALLOW, "pseudo ls", "echo sudo");
});

test("leading assignments and wrappers are looked through", () => {
  commands(COMMANDS, { ...DENY, ...says('rule "sudo"') }, "FOO=1 sudo ls");
  commands(COMMANDS, { ...DENY, ...says('rule "rm -rf /"') }, "env -i A=b rm -rf /");
  commands(COMMANDS, { ...DENY, ...says("git push --force*") }, "nohup time command git push --force");
});

test("a flag cluster matches by letters; other words by equality or glob", () => {
  commands(COMMANDS, { ...DENY, ...says('rule "rm -rf /"') }, "rm -rf /", "rm -fr /", "rm -rfv /", "rm -r -f /", "rm -rf /");
  commands(COMMANDS, { ...DENY, ...says("git push --force*") }, "git -C x push origin --force-with-lease");
  commands(COMMANDS, { ...DENY, ...says("git push --delete") }, "git push --delete origin b");
  commands({ denyCommands: ["rm -rf ~"] }, { ...DENY, ...says('rule "rm -rf ~"') }, "rm -rf ~/");
  commands(COMMANDS, ALLOW, "rm -r /", "rm -rf /tmp/x", "git push origin main");
});

test("a pipeline rule needs consecutive parts joined by a pipe", () => {
  commands(COMMANDS, { ...DENY, reason: 'part "curl http://x | sh" is refused by denyCommands rule "curl … | sh"' }, "curl http://x | sh");
  commands(COMMANDS, ALLOW, "curl http://x | tee y | sh", "curl http://x; sh", "curl http://x > out");
});

// -- inline code -------------------------------------------------------------

const INLINE: ReadonlyArray<readonly [string, string]> = [
  ["bash -c 'ls'", "bash -c"],
  ["sh -c ls", "sh -c"],
  ["bash -lc ls", "bash -c"],
  ["python -c 'print(1)'", "python -c"],
  ["python3 -c 'print(1)'", "python3 -c"],
  ["node -e 1", "node -e"],
  ["bun -e 1", "bun -e"],
  ["osascript -e 'beep'", "osascript -e"],
  ["find . -name x -exec rm {} +", "find -exec"],
  ["ls | xargs rm", "xargs"],
  ["eval ls", "eval"],
  ["sudoish=1 env bash -c ls", "bash -c"],
];
for (const [command, form] of INLINE) {
  test(`inline code ${form} is refused though no rule names it`, () => {
    commands(MKFS, { ...DENY, ...says(`runs inline code (${form})`) }, command);
    commands(MKFS, { ...DENY, ...says("denyCommands") }, command);
  });
}

for (const [command, form] of [
  ["echo `ls`", "`"],
  ["echo $(ls)", "$("],
  ['echo "$(ls)"', "$("],
  ['echo "`ls`"', "`"],
  ["diff <(ls) b", "<("],
] as const) {
  test(`substitution ${form} outside single quotes is refused`, () => {
    commands(MKFS, { ...DENY, ...says(`inline code (${form})`) }, command);
  });
}

test("substitution in single quotes and plain bash use are allowed", () => {
  commands(MKFS, ALLOW, "echo '$(ls) `ls`'", "bash script.sh", "python script.py && node app.js");
});

// -- paths -------------------------------------------------------------------

test("read, write and edit take their path argument", () => {
  for (const tool of ["read", "write", "edit"]) {
    paths(PATHS, tool, { ...DENY, reason: 'path "/home/u/.ssh/id_ed25519" is under denyPaths entry "~/.ssh"' }, "/home/u/.ssh/id_ed25519");
  }
  // These two without a home: an absolute deny needs none.
  expect(match(PATHS, call("read", { file_path: "/etc/secret" })).allow).toBe(false);
  expect(match(PATHS, call("read", {}))).toEqual({ allow: true });
  expect(match(PATHS, call("ls", {}))).toEqual({ allow: true });
  paths(PATHS, "read", ALLOW, "/home/u/.sshx/key", "/home/u");
  paths(PATHS, "grep", DENY, "/etc/secret/a");
});

test("~ is expanded, relative paths are joined to cwd, and .. is resolved", () => {
  paths(PATHS, "read", DENY, "~/.ssh", "a/../../../../etc/secret", ".git/config", "sub/../.git/config/");
  paths(PATHS, "read", { ...DENY, ...says("/etc/secret") }, "../../../etc/secret/x");
  paths(PATHS, "read", ALLOW, "~", "~other/.ssh", "../project/../x", "../other/.git/config");
  paths({ denyPaths: ["/"] }, "read", DENY, "/anything");
  paths({ denyPaths: [] }, "read", ALLOW, "/anything");
});

test("a path that only looks safe lexically is allowed: symlinks are not followed", () => {
  // `link` could point at ~/.ssh on disk; the matcher never asks the file system.
  paths(PATHS, "read", ALLOW, "link/id_ed25519");
  commands(PATHS, ALLOW, "cat link/id_ed25519");
  commands(PATHS, DENY, "cat $HOME/.ssh/id_ed25519");
});

test("bash arguments that look like paths are checked", () => {
  commands(PATHS, { ...DENY, reason: 'path "~/.ssh/id_ed25519" is under denyPaths entry "~/.ssh"' }, "cat ~/.ssh/id_ed25519");
  commands(
    PATHS,
    DENY,
    "echo hi && cat ../../../etc/secret/x",
    "cat '/etc/secret'",
    "cp src/a.ts /etc/secret/",
    "echo x > ~/.ssh/authorized_keys",
    "echo x >~/.ssh/authorized_keys",
    "echo x 2>>/etc/secret/log",
    "tool --out=/etc/secret/f",
    "/etc/secret/run",
    "cat .git/config",
    "echo '~/.ssh'", // quoted words are still words
  );
  commands(PATHS, ALLOW, "ls -la src && cat README.md 2>&1");
});

test("commands are checked before paths, and both apply to one call", () => {
  const both = { ...COMMANDS, ...PATHS };
  commands(both, { ...DENY, ...says("denyCommands") }, "sudo cat ~/.ssh/x");
  commands(both, { ...DENY, ...says("denyPaths") }, "cat ~/.ssh/x");
});

test("the matcher keeps no state between calls", () => {
  const first = bash(COMMANDS, "sudo ls");
  bash(COMMANDS, "echo 'unterminated");
  expect(bash(COMMANDS, "sudo ls")).toEqual(first);
});

// -- find --------------------------------------------------------------------

const WORK = withDefaultAccess({ defaultAsks: false, background: true });
const SSH: Want = { allow: false, rule: "~/.ssh" };
const SUDO: Want = { allow: false, rule: "sudo" };

test("find filter patterns are not paths, while start paths and actions are still judged", () => {
  commands(
    WORK,
    ALLOW,
    "find desktop -maxdepth 4 -not -path '*/node_modules/*' -not -path '*/.git/*' | sort",
    "find desktop -maxdepth 4 | sort",
    "find . -path '*/node_modules/*'",
    "find . -not -path '*/node_modules/*'",
    "find . ! -path '*/.git/*'",
    "find . -name '.git/config'",
    "find . -iname '*/node_modules/*'",
    "find . -ipath '*/.git/config'",
    "find . -wholename '*/.git/hooks/*'",
    "find . -regex '.*/[.]git/.*'",
    "find . -iregex '.*/[.]ssh/.*'",
    "env find . -path '*/.git/*' -name '*.ts'",
  );
  commands(WORK, SSH, "find ~/.ssh", "find ~/.ssh . -name '*.ts'", "find . ~/.ssh -name x");
  commands(WORK, { allow: false, rule: ".git/config" }, "find .git/config");
  commands(withDefaultAccess({ defaultAsks: false, background: true, denyPaths: [".git"] }), { allow: false, rule: ".git" }, "find .git -name '*.ts'");
  commands(
    WORK,
    REFUSE,
    "find . -fprint ~/.ssh/authorized_keys",
    "find . -fprint0 ~/.ssh/id",
    "find . -fprintf ~/.ssh/id %p",
    "find . -fls ~/.ssh/id",
    "find . -exec rm ~/.ssh/id {} +",
    "find . -execdir rm ~/.ssh/id {} +",
    "find . -ok rm ~/.ssh/id {} ;",
    "find . -okdir rm ~/.ssh/id {} ;",
  );
  commands(
    withDefaultAccess({}),
    { ...ASK, rule: "inline code" },
    "find . -name '*.ts' -exec rm {} +",
    "find . -execdir cat {} ;",
    "find . -ok cat {} ;",
    "find . -okdir cat {} ;",
  );
  commands(
    withAccessLevel({}, "edits"),
    { ...ASK, rule: "level" },
    "find . -delete",
    "find . -fprint out",
    "find . -fprint0 out",
    "find . -fprintf out %p",
    "find . -fls out",
  );
});

test("a find redirection is skipped while its target stays judged as a path", () => {
  commands(
    WORK,
    ALLOW,
    "find . -maxdepth 4 2>/dev/null -path '*/node_modules/*'",
    "find . -maxdepth 4 2> /dev/null -not -path '*/node_modules/*'",
    "find . -path 2>/dev/null '*/node_modules/*'",
    "find . -path 2> /dev/null '*/node_modules/*'",
    "find . -name 2>/dev/null '*.ts'",
    "find . -maxdepth 4 <<< word -path '*/node_modules/*'",
    "find . -maxdepth 4 <<EOF -path '*/node_modules/*'",
    "find . -maxdepth 4 << EOF -path '*/node_modules/*'",
  );
  commands(WORK, SSH, "find . 2>~/.ssh/log -name '*.ts'", "find . 2> ~/.ssh/log -name '*.ts'", "find . -name '*.ts' 2>~/.ssh/log");
});

test("find global options and -newerXY primaries before filters are parsed", () => {
  commands(
    WORK,
    ALLOW,
    "find -H . -name '*.ts'",
    "find -L . -path '*/node_modules/*'",
    "find -P . -path '*/node_modules/*'",
    "find -D exec . -name '*.ts'",
    "find -O3 . -path '*/node_modules/*'",
    "find . -newermt 2020 -path '*/node_modules/*'",
    "find . -newerXY 2020 -name '*.ts'",
  );
});

test("find exec arguments are ordinary words until their terminator, then find filters resume", () => {
  // A chat's default asks about inline code; the path deny wins over that ask.
  commands(
    withDefaultAccess({}),
    { ...DENY, rule: "~/.ssh" },
    "find . -exec cat -path ~/.ssh/id {} +",
    "find . -execdir cat -path ~/.ssh/id {} +",
    "find . -ok cat -path ~/.ssh/id {} ;",
    "find . -okdir cat -path ~/.ssh/id {} ;",
  );
  commands(WORK, SSH, "find . -exec find -path ~/.ssh/id {} +", "find . -exec echo + -path ~/.ssh/id {} +");
  commands(WORK, ALLOW, "find . -exec echo {} + -path '*/node_modules/*'", "find . -exec echo {} \\; -name '.git/config'");
});

test("find primaries consume their operands so later actions are still judged", () => {
  commands(
    WORK,
    SSH,
    "find . -fprint -path -exec cat -- -name ~/.ssh/id {} +",
    "find . -fprint0 -path -exec cat ~/.ssh/id {} +",
    "find . -fls -path -exec cat ~/.ssh/id {} +",
    "find . -fprintf -path -name -exec cat ~/.ssh/id {} +",
    "find . -printf -path -exec cat ~/.ssh/id {} +",
    "find . -type -path -exec cat ~/.ssh/id {} +",
    "find . -newer -path -exec cat ~/.ssh/id {} +",
    "find . -perm -path -exec cat ~/.ssh/id {} +",
    "find . -name -path -exec cat ~/.ssh/id {} +",
    "find . -path -path -exec cat ~/.ssh/id {} +",
  );
  commands(WORK, { allow: false, rule: ".git/config" }, "find . -fprint -path '*/.git/*'");
  commands(WORK, SUDO, "find . -fprint -path -exec sudo ls {} +");
});

test("an unknown find primary falls back to judging every later word as a path", () => {
  commands(
    WORK,
    REFUSE,
    "find . -unknown -path '*/node_modules/*'",
    "find . -unknown -name '.git/config'",
    "find . -path '*/node_modules/*' -unknown -path '*/.git/*'",
  );
  commands(WORK, SUDO, "find . -unknown -exec sudo ls {} +");
  commands(WORK, SSH, "find . -unknown -exec cat ~/.ssh/id {} +");
});

test("find file-writing action operands are judged as paths and writes", () => {
  commands(WORK, SSH, "find . -fprint ~/.ssh/id", "find . -fprint0 ~/.ssh/id", "find . -fls ~/.ssh/id", "find . -fprintf ~/.ssh/id %p");
  commands(
    withAccessLevel({}, "edits"),
    { allow: false, rule: ".git" },
    "find . -fprint .git/info/exclude",
    "find . -fprint0 .git/info/exclude",
    "find . -fls .git/info/exclude",
    "find . -fprintf .git/info/exclude %p",
  );
});

// -- grants ------------------------------------------------------------------

const GRANTS: AccessProfile = {
  denyCommands: ["rm"],
  grants: [
    { waitId: "w1", kind: "command", value: "rm -rf build" },
    { waitId: "w2", kind: "path", value: "/etc/secret", tool: "write" },
  ],
};

/** The wait id of the grant that covers the call, or none. */
function covered(profile: AccessProfile, tool: string, input: Record<string, unknown>): string | undefined {
  return findGrant(profile, call(tool, input), { home: HOME })?.waitId;
}

test("a grant covers the call that equals its value exactly", () => {
  expect(covered(GRANTS, "bash", { command: "rm -rf build" })).toBe("w1");
  for (const command of ["rm -rf build ", "rm -rf build && ls", "rm -rf other"]) {
    expect([command, covered(GRANTS, "bash", { command })]).toEqual([command, undefined]);
  }
  // A command grant does not cover a path call, nor a path grant a command.
  expect(covered(GRANTS, "read", { path: "rm -rf build" })).toBeUndefined();
  expect(covered(GRANTS, "bash", { command: "/etc/secret" })).toBeUndefined();
});

test("a path grant covers the same file under any spelling, and only that file", () => {
  expect(covered(GRANTS, "write", { path: "/etc/secret" })).toBe("w2");
  expect(covered(GRANTS, "write", { file_path: "/etc/../etc/secret" })).toBe("w2");
  expect(covered(GRANTS, "write", { path: "/etc/secret2" })).toBeUndefined();
  expect(covered(GRANTS, "write", { path: "/etc/secret/inner" })).toBeUndefined();
});

test("a path grant covers the tool the person approved and no other", () => {
  for (const tool of ["read", "edit", "grep", "find", "ls"]) {
    expect([tool, covered(GRANTS, tool, { path: "/etc/secret" })]).toEqual([tool, undefined]);
  }
  // A path grant without a tool covers nothing.
  expect(covered({ grants: [{ waitId: "w3", kind: "path", value: "/etc/secret" }] }, "write", { path: "/etc/secret" })).toBeUndefined();
});

test("a grant does not change what match says; the caller uses it up", () => {
  commands(GRANTS, DENY, "rm -rf build");
  expect(covered({ denyCommands: ["rm"] }, "bash", { command: "rm -rf build" })).toBeUndefined();
});

// -- askCommands -------------------------------------------------------------

const ASKING: AccessProfile = { askCommands: ["git push", "rm -r", "brew install"] };
const asksFor = (rule: string): Want => ({ ...ASK, kind: "command", rule });

test("a command that matches askCommands asks, with the whole command as the value", () => {
  commands(ASKING, { ...asksFor("git push"), reason: 'part "git push origin main" matches askCommands rule "git push"', value: "git push origin main" }, "git push origin main");
  commands(ASKING, asksFor("brew install"), "make && brew install jq");
  commands(ASKING, asksFor("rm -r"), "env A=1 rm -rf build");
});

test("a command that matches no askCommands rule is allowed", () => {
  commands(ASKING, ALLOW, "git status && ls");
  commands({ askCommands: [] }, ALLOW, "git push");
});

test("deny wins over ask, and ask wins over allow", () => {
  const both: AccessProfile = { denyCommands: ["git push --force*"], askCommands: ["git push"] };
  // Only the ask rule matches: ask.
  commands(both, asksFor("git push"), "git push origin");
  // Both match: the deny is the verdict and nobody is asked.
  commands(both, { ...DENY, ...says('denyCommands rule "git push --force*"') }, "git push --force origin");
  // A deny in another part of the command wins over an ask in this one.
  commands({ denyCommands: ["sudo"], askCommands: ["git push"] }, DENY, "git push && sudo ls");
  // A denied path wins over an ask.
  commands({ denyPaths: ["~/.ssh"], askCommands: ["git push"] }, { ...DENY, ...says("denyPaths") }, "git push ~/.ssh/id");
  // Ask over allow.
  commands({ ...COMMANDS, ...ASKING }, asksFor("git push"), "git push");
  commands({ ...COMMANDS, ...ASKING }, ALLOW, "git status");
});

test("inline code asks while askCommands is set and is allowed without it", () => {
  commands(ASKING, asksFor("inline code"), "bash -c 'git push'", "echo $(whoami)");
  commands({ askCommands: [] }, ALLOW, "bash -c 'git push'");
});

test("an ask verdict is a refusal to a caller that does not know ask", () => {
  commands(ASKING, REFUSE, "git push");
});

test("a one-time grant covers an asked command exactly", () => {
  const profile: AccessProfile = { ...ASKING, grants: [{ waitId: "w9", kind: "command", value: "git push origin main" }] };
  commands(profile, ASK, "git push origin main");
  expect(covered(profile, "bash", { command: "git push origin main" })).toBe("w9");
  expect(covered(profile, "bash", { command: "git push origin other" })).toBeUndefined();
});

// -- askPaths ----------------------------------------------------------------

const PROFILES: AccessProfile = { askPaths: ["~/.zshrc", "~/.*profile"] };

test("a write or edit to an askPaths path asks with the path and the tool", () => {
  for (const [path, rule] of [["~/.zshrc", "~/.zshrc"], ["/home/u/.bash_profile", "~/.*profile"], ["~/.zprofile", "~/.*profile"]] as const) {
    paths(PROFILES, "edit", { ...ASK, kind: "path", value: path, tool: "edit", rule }, path);
  }
  paths(PROFILES, "write", ASK, "~/.zshrc");
});

test("other paths and read tools are allowed", () => {
  paths(PROFILES, "write", ALLOW, "~/.zshrc.bak2/../notes", "/home/u/src/a.ts", "~/x/.profile");
  paths(PROFILES, "read", ALLOW, "~/.zshrc");
});

test("a bash redirect to an askPaths path asks with the whole command; a read does not", () => {
  const command = "echo 'export A=1' >> ~/.zshrc";
  commands(PROFILES, { ...ASK, kind: "command", value: command, rule: "~/.zshrc" }, command);
  commands(PROFILES, ASK, "echo a >~/.profile");
  commands(PROFILES, ALLOW, "cat ~/.zshrc", "echo a > /tmp/x 2>&1");
});

test("deny wins over an askPaths ask", () => {
  const denied = { ...PROFILES, denyPaths: ["~/.zshrc"] };
  paths(denied, "write", DENY, "~/.zshrc");
  commands(denied, DENY, "echo a >> ~/.zshrc");
});

test("a path grant for the tool covers the asked write, and only that", () => {
  const profile: AccessProfile = { ...PROFILES, grants: [{ waitId: "w5", kind: "path", value: "~/.zshrc", tool: "write" }] };
  expect(covered(profile, "write", { path: "~/.zshrc" })).toBe("w5");
  expect(covered(profile, "edit", { path: "~/.zshrc" })).toBeUndefined();
});

// -- readOnly ----------------------------------------------------------------

test("a read-only working directory asks about a write under it, and only a write", () => {
  const profile: AccessProfile = { readOnly: true };
  paths(profile, "write", { ...ASK, kind: "path", value: "src/a.ts", tool: "write" }, "src/a.ts");
  paths(profile, "edit", { ...ASK, tool: "edit" }, `${CWD}/b.ts`);
  paths(profile, "read", ALLOW, "src/a.ts");
  paths(profile, "write", ALLOW, "/tmp/scratch");
  paths({}, "write", ALLOW, "src/a.ts");
});

test("a read-only working directory asks about a bash redirect into it, and a deny still wins", () => {
  commands({ readOnly: true }, { ...ASK, kind: "command" }, "echo hi > notes.txt");
  commands({ readOnly: true }, ALLOW, "ls -la");
  paths({ readOnly: true, denyPaths: ["src"] }, "write", DENY, "src/a.ts");
});

// -- the read-only allowlist -------------------------------------------------

function readOnlyCommands(expected: boolean, ...list: readonly string[]): void {
  for (const command of list) expect([command, isReadOnlyCommand(command)]).toEqual([command, expected]);
}

test("commands that only read are on the read-only allowlist", () => {
  readOnlyCommands(
    true,
    "git status", "git log --oneline -5", "git -C . log --oneline -5", "git --no-pager log --oneline -5", "git -C . --no-pager status",
    "git diff HEAD~1", "git show abc", "git blame a.ts", "git branch --list", "ls -la src",
    "cat a.ts | head -5 | wc -l", "grep -rn foo src", "rg foo", "find . -name '*.ts'", "sed -n 1,5p a.ts", "sed -n 3p a.ts",
    "bun test packages/x", "bunx tsc --noEmit", "git status && git log | head", "pwd",
    "echo done", "printf '%s\\n' x", "sort a.ts", "uniq -c a.ts", "cut -f1 a.ts", "tr a b", "basename src/a.ts",
    "dirname src/a.ts", "realpath src/a.ts", "readlink src/a.ts", "date", "env", "jq . a.json", "diff a.ts b.ts", "cmp a.ts b.ts",
  );
});

test("the two commands from C-0022 only read", () => {
  readOnlyCommands(
    true,
    "cd /home/ada/code/atlas && ls && git log --oneline -5",
    'cd /home/ada/code/atlas && grep -rni "codex" --include=* -l . 2>/dev/null | head -50',
  );
});

test("a cd only changes the directory; the parts after it are still checked one by one", () => {
  readOnlyCommands(true, "cd /tmp && ls -la");
  readOnlyCommands(false, "cd x && rm y", "cd x && cat a > b");
});

test("a redirection that writes nowhere is allowed, and any other is not", () => {
  readOnlyCommands(
    true,
    "ls >/dev/null", "ls 2>/dev/null", "ls 2> /dev/null", "ls &>/dev/null", "ls &> /dev/null", "ls >>/dev/null",
    "ls 2>&1", "ls 1>&2", "ls nope 2>&1 | head", "sort a.ts >/dev/null", "echo hi 2>/dev/null",
  );
  readOnlyCommands(
    false,
    "ls > out.txt", "ls >out.txt", "ls 2> out.txt", "printf x > f", "echo hi > f", "sort -o x", "sort --output=x",
    "sort --compress-program=./pack a.ts", "sort --compress-program ./pack a.ts",
    "ls 2>&3", "ls 3>&1", "ls &>out.txt", "uniq a b", "uniq -- a b", "printf -v x %s hi", "date -s now", "date --set=now",
    "jq -i . a.json", "jq --in-place . a.json", "diff --output=x a b", "env ls",
  );
});

test("everything else is not read-only: redirects, tee, sed -i, cp, mv, git writes, a pipeline whose last stage writes", () => {
  readOnlyCommands(
    false,
    "echo x > a.ts", "echo x >> a.ts", "echo x &> a.ts", "cat a 2> b", "cat a >| b", "ls | tee out", "cat a.ts | tee b.ts", "sed -i s/a/b/ a.ts",
    "sed -n 'w out' a.ts", "sed s/a/b/ a.ts", "cp a b", "mv a b", "rm a", "touch a", "git checkout main", "git commit -am x", "git add .", "git push",
    "git branch newbranch", "git -C . commit -am x", "git --no-pager commit -am x", "git -c core.fsmonitor=/tmp/x status", "git diff --output=out", "find . -delete", "find . -exec rm {} ;", "find . -fprint out",
    "rg --pre ./x foo", "tree -o out", "bunx tsc -b", "bunx tsc", "bun run build", "bun install", "ls $(touch a)", "ls `touch a`", "FOO=1 ls", "bash -c 'ls'",
    "cat a; rm b", "cat a && touch b", "cat a & touch b", "python3 x.py", "node -e 1", "xargs rm", "dd if=a of=b",
  );
});

test("git -C still has its directory checked by the path rules", () => {
  const profile: AccessProfile = { readOnly: true, denyPaths: ["~/.ssh"] };
  commands(profile, SSH, "git -C ~/.ssh log", "git --no-pager -C ~/.ssh log");
  commands(profile, ALLOW, "git -C . log");
});

test("a read-only directory asks about a command that is not on the allowlist, and lets a reading one run", () => {
  commands({ readOnly: true }, ALLOW, "git status | head");
  commands({ readOnly: true }, { ...ASK, kind: "command", rule: "readOnly" }, "sed -i s/a/b/ a.ts");
  commands({ readOnly: true }, { ...ASK, kind: "command" }, "echo hi &> a.ts");
  commands({ readOnly: true, denyCommands: ["git status"] }, DENY, "git status");
  commands({}, ALLOW, "sed -i s/a/b/ a.ts");
});

// -- paths inside a shell command --------------------------------------------

const INLINE_ASK: Want = { ...ASK, rule: "inline code" };

test("denyPaths follows ~, $HOME and ${HOME} in a bash command, quoted or not", () => {
  commands(
    PATHS,
    SSH,
    "cat ~/.ssh/id_rsa",
    'cat "$HOME/.ssh/id_rsa"',
    "cat ${HOME}/.ssh/id_rsa",
    "cat $HOME/.ssh/id_rsa",
    'cd "$HOME" && cat .ssh/id_rsa',
    "cd ~ && cat .ssh/id_rsa",
    "cd ${HOME}/.ssh; cat id_rsa",
  );
});

test("a relative path after cd is matched against the cd target, not the call's cwd", () => {
  commands({ denyPaths: ["~/Code/repo"] }, { allow: false, rule: "~/Code/repo" }, 'cd "$HOME/Code/repo" && printf x > src/file');
  commands({ denyPaths: ["~/Code/repo"] }, ALLOW, "cd /tmp && printf x > src/file");
  commands({ denyPaths: ["/work/project/secret"] }, ALLOW, "cd /tmp && cat secret");
});

test("a path or cd target with an expansion the matcher cannot resolve asks", () => {
  for (const command of ["cat $OTHER/x", "cat ${OTHER}/x", "cat $(pwd)/x", "cat `pwd`/x", "cd $OTHER && ls", "cat ~other/x"]) {
    commands(PATHS, { ...INLINE_ASK, kind: "command", value: command }, command);
  }
  // a glob in the last component stays inside the denied directory
  commands(PATHS, SSH, "cat ~/.ssh/id_*");
  commands({ askPaths: ["~/.zshrc"] }, INLINE_ASK, "echo x > $OTHER/f");
});

test("a deny wins over an ask for an unresolved expansion", () => {
  commands(PATHS, SSH, "cat $OTHER/x ~/.ssh/id_rsa");
  commands(PATHS, DENY, "cd $OTHER && cat ~/.ssh/id_rsa");
});

test("a plain command with no expansion is still allowed under denyPaths", () => {
  commands(PATHS, ALLOW, "cat src/a.ts && cd docs && ls ./b", 'echo "$HOME is home" | cat');
});

test("positional parameters ask; combined cd options are not the target", () => {
  commands(PATHS, INLINE_ASK, "cat /home/u/$1/.ssh/id", "cd $1 && cat .ssh/id", "cat /home/u/$@/x");
  commands(PATHS, SSH, 'cd -LP "$HOME" && cat .ssh/id_rsa', "cd -P -L ~ && cat .ssh/id_rsa", "cd -L -- ~ && cat .ssh/id_rsa");
});

test("the directory is unknown after anything that can change it but is not modelled: later relative paths ask", () => {
  commands(
    PATHS,
    INLINE_ASK,
    '{ cd "$HOME"; cat .ssh/id_rsa; }',
    '(cd "$HOME"); cat .ssh/id_rsa',
    'if true; then cd "$HOME"; fi; cat .ssh/id_rsa',
    'for d in a; do cd "$HOME"; done; cat .ssh/id_rsa',
    "while false; do :; done; cat .ssh/id_rsa",
    'case x in x) cd "$HOME";; esac; cat .ssh/id_rsa',
    'f() { cd "$HOME"; }; f; cat .ssh/id_rsa',
    'eval cd "$HOME"; cat .ssh/id_rsa',
    "source ./x.sh; cat .ssh/id_rsa",
    ". ./x.sh; cat .ssh/id_rsa",
    "exec true; cat .ssh/id_rsa",
    'builtin cd "$HOME" && cat .ssh/id_rsa',
    'command cd "$HOME" && cat .ssh/id_rsa',
    'env cd "$HOME" && cat .ssh/id_rsa',
    'pushd "$HOME" && cat .ssh/id_rsa',
    'pushd "$HOME" && pushd /tmp && pushd +1 && cat .ssh/id_rsa',
    "popd && cat .ssh/id_rsa",
    "cd - && cat .ssh/id_rsa",
    "cd && cat .ssh/id_rsa",
    "CDPATH=/home/u cd .ssh; cat id_rsa",
    'cd "$HOME" | cat; cat .ssh/id_rsa',
  );
  // a modelled cd in a chain still moves the directory, and a deny wins over the ask
  commands(PATHS, SSH, 'true || cd "$HOME"; cat .ssh/id_rsa', "{ cd /tmp; }; cat ~/.ssh/id_rsa");
});

test("an unknown directory covers the command name; pushd -n keeps the directory; $'…' words are read", () => {
  commands(PATHS, INLINE_ASK, 'pushd "$HOME" && pushd /tmp && pushd +1 && .ssh/id_rsa');
  commands({ denyPaths: [".git/config"] }, REFUSE, "pushd -n /tmp && cat .git/config");
  commands(PATHS, SSH, "cat $'/home/u/.ssh/id_rsa'");
  commands(PATHS, INLINE_ASK, "cat $'/home/u/\\x2essh/id_rsa'");
});

test("a glob is judged by its literal prefix: refused when it can reach a denied path, asked when unsure", () => {
  commands(
    PATHS,
    SSH,
    "cat ~/.ss*/id_rsa", "cat ~/.ssh/*", "cat ~/*/id_rsa", "cat ~/.s[s]h/x", "cat /home/u/.ss?/x",
    "cat /home/u/[[:alpha:]]ssh/id", "cat /home/u/[[:punct:]]ssh/id_rsa", "cat /home/u/[^[:alpha:]]ssh/id", "cat /home/u/[]x.]ssh/id",
    "cat /home/u/{.ssh,tmp}/id", "cat /home/u/{a,b}/id", "cat /home/u/@(.ssh|tmp)/id", "cat /home/u/!(tmp)/id", "cat /home/u/+(.ssh)/id", "cat ~/**/id",
  );
  // a cd target with a glob asks (or is refused when the word itself reaches a denied path)
  commands({ denyPaths: ["/etc/secret"] }, ASK, "cd /tmp/* && cat file");
  commands(PATHS, REFUSE, "cd ~/.ss* && cat id_rsa");
  commands({ denyPaths: ["/tmp/secret"] }, { allow: false, rule: "/tmp/secret" }, "cd /tmp/?ecret && cat file");
  // a glob followed by .. cannot be judged by its prefix
  commands(PATHS, ASK, "cat /tmp/x*/../../home/u/.ssh/id");
  commands(PATHS, ALLOW, "ls src/*.ts", "cat /tmp/{a,b}/x", "cat /tmp/[[:digit:]]x/id");
});

// -- MCP tools ---------------------------------------------------------------

function mcp(profile: AccessProfile, server: string, tool: string, cwd = CWD): Verdict {
  return on(profile, "mcp", { server, tool }, cwd);
}

test("an MCP tool is under the profile when it has allowMcp: a listed tool runs, any other asks as a write", () => {
  const profile: AccessProfile = { allowMcp: ["notes.echo", "files.*"] };
  expect(mcp(profile, "notes", "echo")).toEqual({ allow: true });
  expect(mcp(profile, "files", "anything")).toEqual({ allow: true });
  judged("notes.wipe", mcp(profile, "notes", "wipe"), { ...ASK, kind: "command", value: "mcp notes.wipe" });
  // An empty list is still a list: nothing is known, so everything asks.
  judged("notes.echo", mcp({ allowMcp: [] }, "notes", "echo"), ASK);
  // A one-time permission covers that exact tool only.
  const grants = [{ waitId: "w1", kind: "command" as const, value: "mcp notes.wipe" }];
  expect(covered({ grants }, "mcp", { server: "notes", tool: "wipe" })).toBe("w1");
  expect(covered({ grants }, "mcp", { server: "notes", tool: "echo" })).toBeUndefined();
});

test("an MCP tool is not under the profile when allowMcp is absent", () => {
  expect(mcp({}, "notes", "echo")).toEqual({ allow: true });
  // A malformed MCP call is not judged either, as for any tool the profile does not know.
  expect(on({}, "mcp", {})).toEqual({ allow: true });
});

// -- readPaths and writePaths ------------------------------------------------

const ATTACHMENTS = "/home/u/.operad/attachments/chat";

test("readPaths lets a read through a deny of its ancestor and nothing else", () => {
  const profile: AccessProfile = {
    denyPaths: ["/home/u/.operad/attachments", "/home/u/.operad/store"],
    readPaths: [`${ATTACHMENTS}/C-0001`],
  };
  paths(profile, "read", ALLOW, `${ATTACHMENTS}/C-0001/m/a.png`);
  paths(profile, "ls", ALLOW, `${ATTACHMENTS}/C-0001`);
  // Another chat's directory, a path that climbs out, and the rest of the home stay denied.
  paths(profile, "read", DENY, `${ATTACHMENTS}/C-0002/m/a.png`, `${ATTACHMENTS}/C-0001/../C-0002/a.png`, "/home/u/.operad/store/log.sqlite");
  // A write there asks; it does not go through.
  paths(profile, "write", REFUSE, `${ATTACHMENTS}/C-0001/m/a.png`);
  // A command that only reads may use it; one that writes or reads elsewhere may not.
  commands(profile, ALLOW, `cat ${ATTACHMENTS}/C-0001/m/a.txt`);
  commands(
    profile,
    REFUSE,
    `cat ${ATTACHMENTS}/C-0002/m/a.txt`,
    `cat ${ATTACHMENTS}/C-0001/m/a.txt /home/u/.operad/store/x`,
    `rm ${ATTACHMENTS}/C-0001/m/a.txt`,
  );
});

test("writePaths lets a change through the deny and the readPaths ask that hold it, and nothing else", () => {
  const profile: AccessProfile = {
    level: "edits",
    denyPaths: ["/w", "/w/notes/kept"],
    readPaths: ["/w"],
    writePaths: ["/w/notes"],
  };
  const change = (path: string, given: AccessProfile = profile) =>
    match(given, call("write", { path }), { home: HOME, caseInsensitive: false });
  expect(change("/w/notes/a/b.md")).toEqual({ allow: true });
  for (const path of ["/w/a.md", "/w/notes2/a.md", "/w/notes/../a.md", "/w/notes/kept/a.md"]) {
    judged(path, change(path), DENY);
  }
  // The profile's own asks, the level ask, a read-only profile and claude's own configuration still ask.
  for (const given of [
    { ...profile, askPaths: ["/w/notes/a"] },
    { ...profile, askPaths: ["/w"] },
    { ...profile, level: "ask" },
    { ...profile, level: "plan" },
    { ...profile, level: "full", readOnly: true },
    // Whether or not the folder is one the agent may read through a deny.
    { ...profile, level: "plan", readPaths: [] },
    { ...profile, level: "plan", readPaths: ["/w/notes"] },
  ] as const) {
    judged(given, change("/w/notes/a/b.md", given), ASK);
  }
  judged("claude's own", change("/w/notes/.claude/settings.json"), ASK);
  judged("a git directory", change("/w/notes/.git/x"), { allow: false, rule: ".git" });
  const full = { ...profile, level: "full" as const };
  commands(full, ALLOW, "rm /w/notes/a*");
  commands(full, REFUSE, "rm /w/notes/k*");
  // A pattern that may match beside the folder or climb out of it is refused.
  const plain = { ...full, denyPaths: ["/w"] };
  commands(plain, ALLOW, "rm /w/notes/k*");
  commands(plain, REFUSE, "rm -r /w/notes*", "rm /w/*", "rm /w/notes/{a,../a.md}");
});

test("a write under readPaths asks, where no deny covers it; a write elsewhere is as before", () => {
  const profile: AccessProfile = { readPaths: [`${ATTACHMENTS}/C-0001`] };
  paths(profile, "write", ASK, `${ATTACHMENTS}/C-0001/m/a.txt`);
  paths(profile, "write", ALLOW, "/work/project/a.txt");
  commands(profile, ASK, `echo x > ${ATTACHMENTS}/C-0001/m/a.txt`);
  // A write there still asks at full, where the profile's own askPaths do not.
  paths({ ...profile, level: "full" }, "write", ASK, `${ATTACHMENTS}/C-0001/m/a.txt`);
});

// -- always allowed ----------------------------------------------------------

const USER_LAYER: AccessProfile = {
  askCommands: ["git push"],
  askPaths: ["~/.zshrc"],
  alwaysAllow: [
    { kind: "command", value: "git push origin main", cwd: CWD },
    { kind: "path", value: "~/.zshrc", tool: "write", cwd: CWD },
  ],
};

test("an always-allowed command lets the exact command and cwd through without asking", () => {
  commands(USER_LAYER, ALLOW, "git push origin main");
  // The same command in another working directory is a new question.
  judged("another cwd", on(USER_LAYER, "bash", { command: "git push origin main" }, "/work/other"), { ...ASK, rule: "git push" });
  // Another command text asks, though the same entry is present.
  commands(USER_LAYER, { ...ASK, rule: "git push" }, "git push origin other");
});

test("an always-allowed path lets the exact tool, path and cwd through without asking", () => {
  paths(USER_LAYER, "write", ALLOW, "~/.zshrc");
  paths(USER_LAYER, "edit", ASK, "~/.zshrc");
  paths(USER_LAYER, "write", ASK, "/home/u/.zshrc");
  judged("another cwd", on(USER_LAYER, "write", { path: "~/.zshrc" }, "/work/other"), ASK);
});

test("an always-allowed entry never lifts a deny", () => {
  const profile: AccessProfile = { ...USER_LAYER, denyCommands: ["git push --force*"], denyPaths: ["~/.zshrc"] };
  commands(profile, DENY, "git push --force origin main");
  paths(profile, "write", DENY, "~/.zshrc");
});

test("an always-allowed command entry lets the exact MCP tool in the same cwd through", () => {
  const profile: AccessProfile = {
    allowMcp: [],
    alwaysAllow: [{ kind: "command", value: "mcp notes.wipe", cwd: CWD }],
  };
  expect(mcp(profile, "notes", "wipe")).toEqual({ allow: true });
  judged("another cwd", mcp(profile, "notes", "wipe", "/work/other"), { ...ASK, kind: "command", value: "mcp notes.wipe" });
  judged("another tool", mcp(profile, "notes", "echo"), { ...ASK, kind: "command", value: "mcp notes.echo" });
});

// -- access levels -----------------------------------------------------------

const LEVEL_BASE: AccessProfile = {
  denyPaths: ["~/.ssh"],
  askCommands: ["brew install"],
  askPaths: ["~/.zshrc"],
};

test("withAccessLevel keeps the profile, sets the level, and makes plan read-only", () => {
  expect(ACCESS_LEVELS).toEqual(["plan", "ask", "edits", "full"]);
  for (const value of ACCESS_LEVELS) expect(isAccessLevel(value)).toBe(true);
  expect(isAccessLevel("smart")).toBe(false);
  expect(withAccessLevel({ denyCommands: ["rm"] }, "ask")).toMatchObject({
    denyCommands: expect.arrayContaining(["sudo", "rm"]),
    level: "ask",
  });
  expect(withAccessLevel({}, "plan")).toMatchObject({ level: "plan", readOnly: true });
});

test("plan asks about a write in the working directory and a command not known to only read", () => {
  const profile = withAccessLevel(LEVEL_BASE, "plan");
  paths(profile, "write", { ...ASK, kind: "path", rule: CWD }, "src/a.ts");
  commands(profile, ALLOW, "git status");
  commands(profile, { ...ASK, rule: "readOnly" }, "make build");
  paths(profile, "read", DENY, "~/.ssh/id_rsa");
});

test("ask asks about every write and every command not known to only read", () => {
  const profile = withAccessLevel(LEVEL_BASE, "ask");
  paths(profile, "write", { ...ASK, rule: "level" }, "src/a.ts", "/tmp/scratch");
  commands(profile, ALLOW, "cat README.md | head");
  commands(profile, { ...ASK, rule: "level" }, "make build");
  paths(profile, "read", ALLOW, "/tmp/notes");
});

test("edits lets a write inside the working directory pass, asks outside it, and asks about a command not known to only read", () => {
  const profile = withAccessLevel(LEVEL_BASE, "edits");
  paths(profile, "write", ALLOW, "src/a.ts");
  paths(profile, "write", { ...ASK, rule: "level" }, "../other/a.ts");
  commands(profile, ALLOW, "git status && ls");
  commands(profile, { ...ASK, rule: "level" }, "make build");
});

test("full adds no ask, and the profile's asks and outward questions do not apply", () => {
  const profile = { ...withAccessLevel(LEVEL_BASE, "full"), background: true };
  paths(profile, "write", ALLOW, "src/a.ts", "/tmp/scratch", "~/.zshrc");
  commands(profile, ALLOW, "make build", "brew install jq", "git push origin main");
  paths(profile, "read", DENY, "~/.ssh/id_rsa");
  paths({ level: "full", denyPaths: ["/etc"] }, "read", DENY, "/etc/passwd");
});

test("at full only a deny and readOnly stop a call; ask rules and outward questions apply below it", () => {
  const base: AccessProfile = {
    denyCommands: ["sudo"],
    denyPaths: ["/etc/secret"],
    askCommands: ["brew install"],
    askPaths: ["~/.zshrc"],
    outwardCommands: ["deploy"],
    background: true,
  };
  for (const value of ["plan", "ask", "edits"] as const) {
    const profile = withAccessLevel(base, value);
    commands(profile, DENY, "sudo ls");
    commands(profile, { ...ASK, rule: "brew install" }, "brew install jq");
    paths(profile, "write", { ...ASK, rule: "~/.zshrc" }, "~/.zshrc");
    commands(profile, { ...ASK, outward: { kind: "command", target: "deploy production" } }, "deploy production");
    paths(profile, "read", DENY, "/etc/secret/key");
  }
  const full = withAccessLevel(base, "full");
  commands(full, DENY, "sudo ls", "cat /etc/secret/key");
  commands(full, ALLOW, "brew install jq", "deploy production");
  paths(full, "write", ALLOW, "~/.zshrc");
});

test("full runs an MCP tool the profile would ask about below it", () => {
  expect(mcp(withAccessLevel({ allowMcp: [] }, "full"), "notes", "wipe")).toEqual({ allow: true });
  for (const value of ["ask", "edits"] as const) judged(value, mcp(withAccessLevel({ allowMcp: [] }, value), "notes", "wipe"), ASK);
  // A background run adds no outward question at full either.
  expect(mcp({ ...withAccessLevel({}, "full"), background: true }, "calendar", "create")).toEqual({ allow: true });
});

test("a read-only profile is not loosened by edits or full", () => {
  const profile = withAccessLevel({ readOnly: true }, "full");
  paths(profile, "write", { ...ASK, rule: CWD }, "src/a.ts");
  commands(profile, { ...ASK, rule: "readOnly" }, "make build");
  paths(profile, "read", ALLOW, "src/a.ts");
});

// -- reading a profile -------------------------------------------------------

test("readProfile keeps only what the matcher reads", () => {
  expect(readProfile({ denyPaths: ["a"], askCommands: ["x"], network: "none" })).toEqual({
    ok: true,
    profile: { denyPaths: ["a"], askCommands: ["x"] },
  });
});

const ENTRY = { waitId: "a", kind: "path", value: "/x", tool: "write" };
const ALWAYS_PATH = { kind: "path", value: "/x", cwd: CWD, tool: "write" };

test.each([
  { askCommands: ["git push"] },
  { askPaths: ["~/.zshrc"] },
  { readPaths: ["/x"] },
  { writePaths: ["/x"] },
  { allowMcp: ["a.b"] },
  { readOnly: true },
  { level: "full" },
  { grants: [ENTRY] },
  { alwaysAllow: [{ kind: "command", value: "ls", cwd: CWD }] },
  { alwaysAllow: [ALWAYS_PATH] },
])("readProfile reads %j", (profile) => {
  expect(readProfile(profile) as unknown).toEqual({ ok: true, profile });
});

test.each([
  [{ denyCommands: "sudo" }, "denyCommands must be an array of strings"],
  [{ denyPaths: [1] }, "denyPaths must be an array of strings"],
  [[], "the access profile must be an object"],
  [{ askCommands: "git push" }, "askCommands must be an array of strings"],
  [{ readOnly: "yes" }, "readOnly must be true or false"],
  [{ level: "smart" }, "level must be one of plan, ask, edits, full"],
])("readProfile names the field at fault: %j", (profile, message) => {
  expect(readProfile(profile)).toEqual({ ok: false, message });
});

test.each([
  { askPaths: 1 },
  { allowMcp: "a.b" },
  { readPaths: "/x" },
  { writePaths: "/x" },
  { grants: "x" },
  { grants: [1] },
  { grants: [{ waitId: "a", kind: "url", value: "x" }] },
  { alwaysAllow: "x" },
  { alwaysAllow: [1] },
  { alwaysAllow: [{ kind: "url", value: "x", cwd: CWD }] },
  { alwaysAllow: [{ kind: "command", value: "ls" }] },
  { alwaysAllow: [{ kind: "path", value: "/x", cwd: CWD }] },
])("readProfile refuses %j", (bad) => {
  expect(readProfile(bad).ok).toBe(false);
});
