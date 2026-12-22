import { describe, expect, test } from "bun:test";
import { defaultAccess, defaultDenies, match, readProfile, withAccessLevel, withDefaultAccess, type AccessProfile } from "../../../src/agents/access/index.ts";

const HOME = "/home/u";
const CWD = "/work/project";

type Verdict = ReturnType<typeof match>;

function bash(profile: AccessProfile, command: string): Verdict {
  return match(profile, { tool: "bash", input: { command }, cwd: CWD }, { home: HOME });
}

function file(profile: AccessProfile, tool: string, path: string): Verdict {
  return match(profile, { tool, input: { path }, cwd: CWD }, { home: HOME });
}

/** Refused outright: nobody is asked. */
function denied(subject: string, verdict: Verdict): void {
  expect([subject, verdict.allow, verdict.allow ? undefined : verdict.ask]).toEqual([subject, false, undefined]);
}

function asked(subject: string, verdict: Verdict): void {
  expect([subject, verdict]).toMatchObject([subject, { allow: false, ask: true }]);
}

function allowed(subject: string, verdict: Verdict): void {
  expect([subject, verdict]).toEqual([subject, { allow: true }]);
}

/** The default list, written out here so a new entry must add its row. */
const DENY_PATHS = [
  "~/.ssh",
  "~/.gnupg",
  "~/.aws",
  "~/.config/gh",
  "~/.radian",
  "~/Library/Keychains",
  "~/Library/Application Support/Google/Chrome",
  "~/Library/Application Support/Firefox",
  "~/Library/Safari",
  ".git/config",
  ".git/hooks",
];

const DENY_COMMANDS = [
  "sudo",
  "su",
  "rm -rf /",
  "rm -rf ~",
  "mkfs",
  "dd",
  "diskutil",
  "shutdown",
  "reboot",
  "launchctl",
  "crontab -r",
  "git push --force*",
  "git push --delete",
  "curl … | sh",
  "wget … | sh",
  "pkill",
  "killall",
];

const ASK_COMMANDS = [
  "git push",
  "brew install",
  "npm install -g",
  "pip install",
  "osascript",
  "open",
  "operad *remove",
  "operad delete",
  "operad cancel",
  "operad *:cancel",
  "operad plugin disable",
];
const ASK_PATHS = ["~/.zshrc", "~/.*profile"];
const OUTWARD_COMMANDS = [
  "git push",
  "gh pr create",
  "gh pr comment",
  "gh issue create",
  "gh issue comment",
  "gh release create",
  "curl",
  "wget",
  "mail",
  "mailx",
  "sendmail",
];
const OUTWARD_ALLOW = ["owner"];

test("the built-in default is exactly the list every chat and step starts from", () => {
  expect(defaultAccess()).toEqual({
    denyPaths: DENY_PATHS,
    denyCommands: DENY_COMMANDS,
    askCommands: ASK_COMMANDS,
    askPaths: ASK_PATHS,
    outwardCommands: OUTWARD_COMMANDS,
    outwardAllow: OUTWARD_ALLOW,
  });
});

test("every default deny path refuses a read and a write under it", () => {
  for (const path of DENY_PATHS) {
    const at = path.startsWith("/") || path.startsWith("~") ? path : `${CWD}/${path}`;
    for (const tool of ["read", "write"]) denied(`${tool} ${path}`, file(defaultAccess(), tool, `${at}/secret`));
  }
});

test("every default deny command refuses a bash call that runs it", () => {
  for (const command of DENY_COMMANDS) denied(command, bash(defaultAccess(), command.replace(" …", " x").replace("*", "")));
});

test("every default ask command and ask path asks a person", () => {
  for (const command of ASK_COMMANDS) asked(command, bash(defaultAccess(), command));
  for (const path of ASK_PATHS) asked(path, file(defaultAccess(), "write", path.replace(".*", ".z")));
});

test("a profile can add to the default but never remove its deny or ask rules", () => {
  const tightened = withDefaultAccess({
    denyPaths: ["/private"],
    denyCommands: ["rm"],
    askCommands: ["make"],
    askPaths: ["/scratch"],
    outwardCommands: ["deploy"],
    outwardAllow: ["telegram:123"],
    readOnly: true,
  });
  expect(tightened.denyPaths).toEqual([...DENY_PATHS, "/private"]);
  expect(tightened.denyCommands).toEqual([...DENY_COMMANDS, "rm"]);
  expect(tightened.askCommands).toEqual([...ASK_COMMANDS, "make"]);
  expect(tightened.askPaths).toEqual([...ASK_PATHS, "/scratch"]);
  expect(tightened.outwardCommands).toEqual([...OUTWARD_COMMANDS, "deploy"]);
  expect(tightened.outwardAllow).toEqual([...OUTWARD_ALLOW, "telegram:123"]);
  expect(tightened.readOnly).toBe(true);
});

test("the default's deny rules hold at every level, and its asks hold below full", () => {
  for (const level of ["plan", "ask", "edits", "full"] as const) {
    const profile = withAccessLevel({}, level);
    denied(level, file(profile, "read", "~/.ssh/id_ed25519"));
    denied(level, bash(profile, "sudo ls"));
    const push = bash(profile, "git push origin main");
    if (level === "full") allowed(level, push);
    else asked(level, push);
  }
});

test("a chat at full runs a command the matcher cannot follow, where edits still asks", () => {
  const full = withAccessLevel({}, "full");
  const edits = withAccessLevel({}, "edits");
  for (const command of ["python3 - <<'PY'\nprint(1)\nPY", "echo $(git rev-parse HEAD)", "cd $DIR && cat notes", 'bash -c "echo hi"']) {
    allowed(command, bash(full, command));
    asked(command, bash(edits, command));
  }
  // The default's own ask rules do not ask at full, and a plain deny still refuses.
  allowed("git push", bash(full, "git push origin main"));
  allowed("write ~/.zshrc", file(full, "write", "~/.zshrc"));
  denied("sudo", bash(full, "sudo ls"));
  denied("cat a denied file", bash(full, "cat ~/.ssh/id_ed25519"));
  denied("read a denied file", file(full, "read", "~/.ssh/id_ed25519"));
});

test("a chat at full runs inline code a profile without askCommands would otherwise refuse", () => {
  const full: AccessProfile = { level: "full", denyCommands: ["mkfs"] };
  for (const command of ['bash -c "echo hi"', "echo $(whoami)"]) allowed(command, bash(full, command));
  denied("mkfs", bash(full, "mkfs /tmp/x"));
});

test("a chat at full still refuses a deny its inline code plainly shows", () => {
  const full: AccessProfile = { level: "full", denyCommands: ["sudo"], denyPaths: ["/etc/secret"] };
  for (const command of ["bash -c 'sudo ls'", "bash -c 'cat /etc/secret/key'", "echo $(sudo ls)", "echo $(cat /etc/secret/key)"]) {
    denied(command, bash(full, command));
  }
  allowed("bash -c echo", bash(full, "bash -c 'echo hi'"));
});

test("a generated step with no profile gets the default asks", () => {
  for (const command of ["git push origin main", 'bash -c "echo hi"']) asked(command, bash(withDefaultAccess(undefined), command));
});

test("defaultDenies is exactly the default's deny lists", () => {
  expect(defaultDenies()).toEqual({ denyPaths: DENY_PATHS, denyCommands: DENY_COMMANDS });
});

test("a task worker keeps the default's denies, not its asks", () => {
  const profile = withDefaultAccess({ defaultAsks: false });
  expect(profile).toMatchObject({ defaultAsks: false, denyPaths: DENY_PATHS, denyCommands: DENY_COMMANDS });
  expect(profile.askCommands).toBeUndefined();
  expect(profile.askPaths).toBeUndefined();

  // The default's ask commands and paths are not asked about.
  allowed("git push", bash(profile, "git push origin main"));
  allowed("write ~/.zshrc", file(profile, "write", "~/.zshrc"));
  // A scripted edit does not ask, whichever form it takes.
  allowed("heredoc", bash(profile, "python3 - <<'PY'\nprint(1)\nPY"));
  expect(bash(profile, 'bash -c "echo hi"').ask).toBeUndefined();
  // The default's denies still refuse.
  denied("sudo", bash(profile, "sudo ls"));
  denied("read a denied file", file(profile, "read", "~/.ssh/id_ed25519"));
});

test("a flow profile still adds its own asks when the default's asks are left out", () => {
  const profile = withDefaultAccess({ defaultAsks: false, askCommands: ["make"], askPaths: ["/scratch"] });
  expect(profile.askCommands).toEqual(["make"]);
  expect(profile.askPaths).toEqual(["/scratch"]);
  asked("make", bash(profile, "make"));
  allowed("git push", bash(profile, "git push origin main"));
});

test("readProfile reads defaultAsks and refuses a malformed one", () => {
  expect(readProfile({ defaultAsks: false })).toEqual({ ok: true, profile: { defaultAsks: false } });
  expect(readProfile({ defaultAsks: "no" })).toEqual({ ok: false, message: "defaultAsks must be true or false" });
});

test("a task worker is never asked or refused for what the matcher cannot follow", () => {
  const worker = withDefaultAccess({ defaultAsks: false });
  const chat = withDefaultAccess({});
  // A chat stops on each of these; a worker runs them.
  const chatStops = [
    "cd /elsewhere && cp a /tmp/b && trap 'mv /tmp/b a' EXIT && perl -0pi -e 's/x/y/' a && bun test x",
    'bash -c "echo hi"',
    "echo $(git rev-parse HEAD)",
    "cd $DIR && cat notes",
  ];
  for (const command of [...chatStops, "python3 - <<'PY'\nprint(1)\nPY"]) {
    allowed(command, bash(worker, command));
    if (chatStops.includes(command)) expect(bash(chat, command).allow).toBe(false);
  }
  // A plain match of a default deny still refuses a worker.
  denied("sudo", bash(worker, "sudo ls"));
  denied("cat a denied file", bash(worker, "cat ~/.ssh/id_ed25519"));
});

describe("an operad command that removes something", () => {
  const REMOVING = [
    "operad dev repo remove blog",
    "operad routines remove r-1",
    "/usr/local/bin/operad bot:routine-remove default:digest",
    "operad secret delete bot notes.TOKEN",
    "operad dev:cancel T-0001-first",
    "operad cancel T-0001-first",
    "cd /tmp && operad plugin disable dev",
  ];

  test("is asked about by a step with no level, and a command that removes nothing is not", () => {
    for (const command of REMOVING) asked(command, bash(withDefaultAccess(), command));
    for (const command of ["operad dev repo list", "operad pending", "operad plugin enable dev"]) {
      allowed(command, bash(withDefaultAccess(), command));
    }
  });

  test("runs without a question at full access and for a dev task, and is refused where operad is denied", () => {
    for (const command of REMOVING) {
      allowed(command, bash(withAccessLevel({}, "full"), command));
      allowed(command, bash(defaultDenies(), command));
      denied(command, bash(withAccessLevel({ denyCommands: ["operad"] }, "full"), command));
    }
  });
});
