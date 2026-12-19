/** The kinds that follow the first one, given for one task by a session and by an app. */

import { afterAll, expect, test } from "bun:test";
import { KINDS_BEYOND_DEFAULT } from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture, raw } from "./http-support.ts";
import { fixture, ok, refused } from "./support.ts";

afterAll(cleanupTempRoots);

test("open_task stores the kinds given in then, and refuses what cannot run", async () => {
  const f = await fixture();
  try {
    const opened = await ok(f, "open_task", { project: "alpha", title: "one", text: "do one", then: [] });
    expect(f.alpha.tasks.get(String(opened.task))?.chain?.map((link) => link.kind)).toEqual(["code"]);
    const before = f.alpha.tasks.list().length;
    const args = { project: "alpha", title: "two", text: "do two" };
    expect(await refused(f, "open_task", { ...args, then: ["missing"] })).toContain("missing");
    expect(await refused(f, "open_task", { ...args, kind: "check", then: ["code"] })).toContain(
      KINDS_BEYOND_DEFAULT,
    );
    expect(f.alpha.tasks.list()).toHaveLength(before);
  } finally {
    await f.stop();
  }
});

test("the HTTP request takes then as open_task does", async () => {
  const f = await httpFixture();
  try {
    const send = (body: Record<string, unknown>) =>
      raw(
        f,
        "POST",
        "/v1/projects/alpha/tasks",
        f.token,
        JSON.stringify({ title: "one", text: "do one", ...body }),
      );
    const opened = await send({ then: [] });
    expect(opened.status).toBe(201);
    const chains = () => f.alpha.tasks.list().map((task) => task.chain?.map((link) => link.kind));
    expect(chains()).toContainEqual(["code"]);
    const before = chains().length;
    const bad = await send({ then: ["missing"] });
    expect(bad.ok).toBe(false);
    expect(((await bad.json()) as { message: string }).message).toContain("missing");
    expect(chains()).toHaveLength(before);
  } finally {
    await f.stop();
  }
});
