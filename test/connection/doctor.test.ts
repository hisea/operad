import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSessionToken, issueBotTools } from "../../src/index.ts";
import type { DoctorAnswer } from "../../src/cli/doctor.ts";
import type { ServiceHost } from "../../src/cli/service.ts";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture, type HttpFixture } from "./http-support.ts";
import { post } from "./support.ts";

afterAll(cleanupTempRoots);

let open: HttpFixture | undefined;
afterEach(async () => {
  await open?.stop();
  open = undefined;
});

const host: ServiceHost = {
  platform: "linux",
  uid: 1,
  userHome: "/nowhere",
  run: () => Promise.resolve({ code: 3, out: "inactive\n" }),
  write: () => undefined,
  read: () => undefined,
  list: () => [],
  remove: () => undefined,
  exists: () => false,
};

async function doctorFixture() {
  let storeSizeCalls = 0;
  const f = await httpFixture({
    userHome: "/nowhere",
    doctor: {
      startedAt: 1_000,
      version: "abcdef1234567890",
      service: { platform: "linux", label: "l", program: ["bun"], home: "/nowhere", port: 8766, path: "" },
      serviceHost: host,
      doctorPath: "",
      doctorCacheMs: 5_000,
      doctorSizes: {
        store: () => {
          storeSizeCalls += 1;
          return 11;
        },
        logs: () => 22,
        workTrees: () => 33,
        free: () => 44,
      },
    },
  });
  open = f;
  writeFileSync(join(f.root, "agents.json"), JSON.stringify({ agents: { pi: {} } }));
  return { f, sizeCalls: () => storeSizeCalls };
}

async function toolCall(f: HttpFixture, token: string, name: string, args: Record<string, unknown> = {}) {
  const response = await post(f.server.url, token, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  return (await response.json()) as {
    result?: { isError?: boolean; structuredContent?: DoctorAnswer; content: { text: string }[] };
    error?: { message: string };
  };
}

async function toolNamesOf(f: HttpFixture, token: string): Promise<string[]> {
  const response = await post(f.server.url, token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const body = (await response.json()) as { result: { tools: { name: string }[] } };
  return body.result.tools.map((tool) => tool.name);
}

describe("the doctor over HTTP and as a tool", () => {
  test("GET /v1/doctor gives coded checks, its age, and the cached answer to the tool", async () => {
    const { f, sizeCalls } = await doctorFixture();
    f.setNow(10_000);
    const answer = await f.api.readDoctor();
    expect(answer.checkedAt).toBe(10_000);
    expect(answer.ageMs).toBe(0);
    const byCode = new Map(answer.checks.map((item) => [item.code, item]));
    const serverPort = Number(new URL(f.server.origin).port);
    expect(byCode.get("home")).toMatchObject({ state: "ok" });
    expect(byCode.get("port")).toMatchObject({
      state: "ok",
      port: serverPort,
      pid: process.pid,
      text: `${serverPort} is held by this serve (pid ${process.pid})`,
    });
    expect(byCode.get("service")).toMatchObject({ state: "off", installed: false, running: false });
    expect(byCode.get("server")).toMatchObject({
      state: "ok",
      version: "abcdef1234567890",
      since: 1_000,
      uptimeMs: 9_000,
      running: true,
    });
    expect(byCode.get("disk")).toMatchObject({
      state: "ok",
      storeBytes: 11,
      logsBytes: 22,
      workTreesBytes: 33,
      usedBytes: 66,
      freeBytes: 44,
    });
    expect(sizeCalls()).toBe(1);

    const viaTool = await toolCall(f, f.session, "doctor");
    expect(viaTool.error).toBeUndefined();
    expect(viaTool.result?.structuredContent).toEqual(answer);

    f.setNow(12_500);
    const cached = await f.api.readDoctor();
    expect(cached.checkedAt).toBe(10_000);
    expect(cached.ageMs).toBe(2_500);
    expect(sizeCalls()).toBe(1);

    f.setNow(20_000);
    const fresh = await f.api.readDoctor();
    expect(fresh.checkedAt).toBe(20_000);
    expect(fresh.ageMs).toBe(0);
    expect(sizeCalls()).toBe(1);
    await f.stop();
    open = undefined;
  });

  test("no made secret appears in the answer, while long ids and names do", async () => {
    const { f } = await doctorFixture();
    const secret = "made-secret-value-261222-abcdef";
    const longProject = "project-id-longer-than-twenty";
    const longBot = "bot-name-longer-than-twenty";
    writeFileSync(join(f.root, "agents.json"), JSON.stringify({ agents: { pi: { model: secret } } }));
    writeFileSync(
      join(f.root, "bots.json"),
      JSON.stringify({ bots: { helper: { name: longBot, folder: longBot, agent: "pi", model: secret } } }),
    );
    writeFileSync(
      join(f.root, "projects.json"),
      JSON.stringify({ projects: { [longProject]: { path: longProject, token: secret } } }),
    );
    writeFileSync(join(f.root, "listen.json"), JSON.stringify({ addresses: [secret] }));
    writeFileSync(join(f.root, "tailnet.json"), JSON.stringify({ allowUsers: [secret] }));
    writeFileSync(join(f.root, "telegram.json"), JSON.stringify({ bot: secret }));
    writeFileSync(join(f.root, "desktop-updates.json"), JSON.stringify({ project: secret, sign: secret }));
    writeFileSync(join(f.root, "mcp-secrets.json"), JSON.stringify({ helper: { files: { API_KEY: secret } } }));
    mkdirSync(join(f.root, "secrets"), { recursive: true, mode: 0o700 });
    chmodSync(join(f.root, "secrets"), 0o700);
    writeFileSync(join(f.root, "secrets", "telegram.json"), JSON.stringify({ token: secret }), { mode: 0o600 });
    writeFileSync(join(f.root, "secrets", "desktop-updater.secret"), secret, { mode: 0o600 });
    mkdirSync(join(f.root, longProject, ".operad"), { recursive: true });
    writeFileSync(join(f.root, longProject, ".operad", "project.json"), JSON.stringify({ checks: [secret] }));

    const answer = await f.api.readDoctor();
    const answerText = JSON.stringify(answer);
    expect(answerText).not.toContain(secret);
    expect(answerText).toContain(longProject);
    expect(answerText).toContain(longBot);
    const viaTool = await toolCall(f, f.session, "doctor");
    expect(JSON.stringify(viaTool)).not.toContain(secret);
    expect(f.logged.join("\n")).not.toContain(secret);
    await f.stop();
    open = undefined;
  });

  test("bots and leads get the doctor tool; a task's session and a review do not", async () => {
    const { f } = await doctorFixture();
    const taskId = "261222-t5ce";
    f.alpha.tasks.open({
      id: taskId,
      owner: { type: "project", id: "alpha" },
      opener: { type: "chat", id: "project-alpha" },
      message: "do it",
      rules: { queue: "default", checks: [], doneBy: "accept" },
    });
    const bot = createSessionToken(f.store, { session: "bot:helper", projects: [], bot: "helper" }).token;
    const task = createSessionToken(f.store, { session: taskId, projects: ["alpha"] }).token;
    const taskGrant = createSessionToken(f.store, { session: "named-like-a-lead", projects: ["alpha"], task: true }).token;
    const review = createSessionToken(f.store, { session: "review:helper", projects: [], bot: "helper" }).token;
    const leadWithTaskName = createSessionToken(f.store, { session: "261222-t5ce-lead", projects: ["alpha"] }).token;
    const leadWithTaskWord = createSessionToken(f.store, { session: "task-lead", projects: ["alpha"] }).token;
    expect(await toolNamesOf(f, f.session)).toContain("doctor");
    expect(await toolNamesOf(f, bot)).toContain("doctor");
    expect(await toolNamesOf(f, leadWithTaskName)).toContain("doctor");
    expect(await toolNamesOf(f, leadWithTaskWord)).toContain("doctor");
    expect(await toolNamesOf(f, task)).not.toContain("doctor");
    expect(await toolNamesOf(f, taskGrant)).not.toContain("doctor");
    expect(await toolNamesOf(f, review)).not.toContain("doctor");
    const refusedTask = await toolCall(f, task, "doctor");
    expect(refusedTask.error?.message).toBe('unknown tool "doctor"');
    const refusedReview = await toolCall(f, review, "doctor");
    expect(refusedReview.error?.message).toBe('unknown tool "doctor"');
    const lead = await toolCall(f, f.session, "doctor");
    expect(lead.result?.isError).toBeUndefined();
    const botAnswer = await toolCall(f, bot, "doctor");
    expect(botAnswer.result?.isError).toBeUndefined();
    expect(botAnswer.result?.structuredContent?.checks.map((item) => item.code)).toEqual(
      lead.result?.structuredContent?.checks.map((item) => item.code),
    );

    const directory = join(f.root, "credentials");
    const tools = issueBotTools({ store: f.store, url: () => f.server.url, directory }, "other", "261222-t5ce");
    if (tools === undefined) throw new Error("no bot tools");
    try {
      expect(tools.operad.tools).not.toContain("doctor");
      const file = readdirSync(directory)[0];
      if (file === undefined) throw new Error("no token file");
      const taskAgentToken = readFileSync(join(directory, file), "utf8");
      expect(await toolNamesOf(f, taskAgentToken)).not.toContain("doctor");
      const refused = await toolCall(f, taskAgentToken, "doctor");
      expect(refused.error?.message).toBe('unknown tool "doctor"');
    } finally {
      tools.end();
    }
    await f.stop();
    open = undefined;
  });
});
