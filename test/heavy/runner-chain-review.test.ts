/** The review as a link of a chain: opened, ended, asked for by hand, restarted, with real git. */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSessionToken, openStore, startMcpServer, type FakeSession, type Task } from "../../src/index.ts";
import { readTask, saveTask } from "../../src/tasks/persistence.ts";
import { ok, refused, type Fixture } from "../connection/support.ts";
import {
  chainWorld,
  commits,
  findsMajor,
  findsNothing,
  makeChainProject,
  openChainWorld,
  says,
  type ChainProjectOptions,
} from "../fixtures/chain-world.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

afterAll(cleanupTempRoots);

type World = Awaited<ReturnType<typeof chainWorld>>;

const CHAIN = ["code", "check", "review"];
const MINOR = { severity: "minor", file: "a.txt", line: 2, summary: "A long line.", fix: "Split it." };

function findsMinor(session: FakeSession): void {
  says(session, `\`\`\`findings\n${JSON.stringify([MINOR])}\n\`\`\``);
}

async function withWorld(options: ChainProjectOptions, run: (w: World) => Promise<void>): Promise<void> {
  const w = await chainWorld(options);
  try {
    await run(w);
  } finally {
    await w.close();
  }
}

/** The lead's tools over a world's server. */
async function withLead(w: World, run: (lead: Fixture) => Promise<void>): Promise<void> {
  const server = startMcpServer({ store: w.store, chats: w.runner.chats, projects: w.runner.served });
  const { token } = createSessionToken(w.store, { session: "lead", projects: ["p"] });
  try {
    await run({ server, token } as unknown as Fixture);
  } finally {
    await server.stop();
  }
}

describe("a chain's review link", () => {
  test("runs as a task with the link's id, read-only, and the chain never waits for a person before it", async () => {
    await withWorld({ chain: CHAIN }, async (w) => {
      const task = w.open("one");
      const states: string[] = [];
      const stop = w.store.watch(() => {
        const now = w.runner.tasks.get(task.id);
        if (now !== undefined) states.push(now.state);
      });
      commits(await w.adapter.session(), "a.txt", "Written.");
      const session = await w.adapter.session();
      const review = w.task(`${task.id}-3`);
      const link = w.task(task.id).links?.[2];
      expect(link).toMatchObject({ kind: "review", state: "open", reviewTaskId: review.id });
      expect(link?.commit).toBe(review.review?.commit);
      expect(git(w.path, ["rev-parse", `work/${task.id}`])).toBe(link?.commit ?? "");
      expect(review).toMatchObject({
        review: { of: task.id }, reviewAutomatic: true, brief: ".operad/brief/review.md", rules: { queue: "review" },
      });
      // A review has no chain, so nothing reviews it.
      expect(review.chain).toBeUndefined();
      expect(review.links).toBeUndefined();
      expect(session.request.access.readOnly).toBeUndefined();
      expect(session.request.prompt).toContain("Brief of review.");
      expect(session.request.prompt).toContain("do one");
      expect(w.task(task.id)).toMatchObject({ state: "working", step: "review" });
      expect(states).not.toContain("pending");
      stop();
      findsMinor(session);
      await w.done(task.id);
      expect(w.links(task.id)).toEqual(["1 code passed", "2 check passed", "3 review passed"]);
      expect(w.task(review.id).findings).toEqual([MINOR as never]);
      expect(w.runner.tasks.list().filter((item) => item.review !== undefined)).toHaveLength(1);
      await withLead(w, async (lead) => {
        const inbox = await ok(lead, "list_inbox");
        expect(inbox.follow_ups).toEqual([
          expect.objectContaining({ task: task.id, review: review.id, findings: [MINOR] }),
        ]);
        await ok(lead, "dismiss_findings", { task: task.id });
        expect((await ok(lead, "list_inbox")).follow_ups).toEqual([]);
      });
    });
  });

  test("is a new agent each time, and an earlier review's findings do not end the next one", async () => {
    await withWorld({ chain: CHAIN }, async (w) => {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      const first = await w.adapter.session();
      findsMajor(first);
      commits(await w.adapter.session(), "b.txt", "Fixed.");
      const second = await w.adapter.session();
      expect(second.id).not.toBe(first.id);
      expect(second.request.prompt).toContain("Brief of review.");
      expect(w.links(task.id)).toEqual([
        "1 code passed", "2 check passed", "3 review returned", "4 check passed", "5 review open",
      ]);
      expect(w.task(`${task.id}-5`).review?.commit).not.toBe(w.task(`${task.id}-3`).review?.commit);
      findsNothing(second);
      await w.done(task.id);
    });
  });

  test("goes on to a check that the chain names after it", async () => {
    await withWorld({ chain: ["code", "review", "check"] }, async (w) => {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      findsNothing(await w.adapter.session());
      await w.done(task.id);
      expect(w.links(task.id)).toEqual(["1 code passed", "2 review passed", "3 check passed"]);
    });
  });

  test("that gives no findings waits for the person", async () => {
    await withWorld({ chain: CHAIN }, async (w) => {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      says(await w.adapter.session(), "Looks fine.");
      const waiting = await w.waiting(task.id);
      expect(waiting.reason).toBe("review gave no findings");
      expect(w.links(task.id).at(-1)).toBe("3 review failed");
    });
  });

  test("that cannot be opened waits for the person", async () => {
    await withWorld({ chain: ["code", "review"] }, async (w) => {
      const task = w.open("one");
      const work = await w.adapter.session();
      // A branch with no history in common with main has nothing to compare.
      git(work.request.cwd, ["checkout", "-q", "--orphan", "other"]);
      git(work.request.cwd, ["commit", "-qm", "alone"]);
      git(work.request.cwd, ["branch", "-M", "other", `work/${task.id}`]);
      says(work, "Written.");
      const waiting = await w.waiting(task.id);
      expect(waiting.reason).toBe("review could not be opened");
      expect(w.links(task.id)).toEqual(["1 code passed", "2 review failed"]);
    });
  });
});

describe("a clean review", () => {
  for (const { name, chain, review } of [
    { name: "with no other setting", chain: CHAIN, review: {} },
    { name: "with no check of its own", chain: ["code", "review"], review: {} },
    { name: "with the old acceptWhenClean off", chain: CHAIN, review: { acceptWhenClean: false } },
  ]) test(`merges the chain, ${name}`, async () => {
    const settings = { doneBy: "accept", review: { queue: "review", rounds: 2, ...review } };
    await withWorld({ chain, settings }, async (w) => {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      findsMinor(await w.adapter.session());
      const ended = await w.reach(task.id, (item) =>
        item.state === "done" || (item.state === "pending" && item.reason !== "waiting for you to accept the task"));
      expect(ended).toMatchObject({ state: "done", acceptedBy: "server" });
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).toContain("a.txt");
      const path = join(w.path, ".operad", "project.json");
      expect(w.logged.filter((line) => line.includes("ignored"))).toEqual(
        "acceptWhenClean" in review ? [`settings ignored in ${path}: review.acceptWhenClean`] : [],
      );
    });
  });
});

describe("accepting a chain", () => {
  test("a file only the person accepts counts from any link of the chain", async () => {
    const settings = { acceptByPerson: ["image.txt"], openerMayAccept: true };
    await withWorld({ chain: ["image", ...CHAIN], settings }, async (w) => {
      const task = w.open("one");
      commits(await w.adapter.session(), "image.txt", "Drawn.");
      commits(await w.adapter.session(), "code.txt", "Written.");
      findsNothing(await w.adapter.session());
      const waiting = await w.waiting(task.id);
      expect(waiting.reason).toBe("changes files only the person accepts: image.txt");
      expect(() => w.runner.done(task.id, { by: "opener" })).toThrow("only the person accepts: image.txt");
      w.accept(task.id);
      expect((await w.done(task.id)).acceptedBy).toBe("person");
    });
  });

  test("only a person who confirms it goes past a major finding, and not once the work changed", async () => {
    const settings = { openerMayAccept: true };
    await withWorld({ chain: CHAIN, rounds: 1, settings }, async (w) => {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      findsMajor(await w.adapter.session());
      await w.waiting(task.id);
      expect(() => w.accept(task.id)).toThrow("major or critical findings");
      expect(() => w.runner.done(task.id, { by: "opener", pastReviewFindings: true })).toThrow("major or critical findings");
      const folder = w.project().worktreePath(task.id);
      commitFile(folder, "late.txt");
      expect(() => w.runner.done(task.id, { by: "person", pastReviewFindings: true })).toThrow("open a new review");
      git(folder, ["reset", "-q", "--hard", "HEAD~1"]);
      w.runner.done(task.id, { by: "person", pastReviewFindings: true });
      await w.done(task.id);
    });
  });

  test("a clean review stays good when the branch only takes in main", async () => {
    await withWorld({ chain: CHAIN, settings: { acceptByPerson: ["a.txt"] } }, async (w) => {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      findsNothing(await w.adapter.session());
      await w.waiting(task.id);
      commitFile(w.path, "other.txt");
      git(w.project().worktreePath(task.id), ["merge", "-q", "--no-ff", "--no-edit", "main"]);
      w.accept(task.id);
      await w.done(task.id);
      expect(w.links(task.id)).toEqual(["1 code passed", "2 check passed", "3 review passed"]);
    });
  });

  for (const way of ["accepted", "closed"] as const) test(`a chain ${way} during its review stops the review`, async () => {
    await withWorld({ chain: CHAIN }, async (w) => {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      const review = await w.adapter.session();
      if (way === "accepted") {
        w.accept(task.id);
        await w.done(task.id);
      } else {
        w.runner.tasks.close(task.id);
      }
      expect(w.links(task.id).at(-1)).toBe("3 review stoppedByPerson");
      expect(w.task(`${task.id}-3`).state).toBe("closed");
      await w.reach(task.id, () => review.stopped);
      expect(git(w.path, ["ls-tree", "--name-only", "main"]).includes("a.txt")).toBe(way === "accepted");
    });
  });
});

describe("open_review on a chain", () => {
  test("opens the next review link, whose findings the chain acts on, and read_task shows both", async () => {
    await withWorld({ chain: CHAIN, settings: { acceptByPerson: ["a.txt"] } }, async (w) => {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      findsMinor(await w.adapter.session());
      const waiting = await w.waiting(task.id);
      await withLead(w, async (lead) => {
        expect(await refused(lead, "open_review", { task: task.id, text: "look", model: "none" })).toContain("none");
        expect(w.task(task.id)).toEqual(waiting);

        const opened = await ok(lead, "open_review", { task: task.id, text: "Look for races." });
        expect(opened).toMatchObject({ task: `${task.id}-4`, reviews: task.id });
        const session = await w.adapter.session();
        expect(session.request.prompt).toContain("Look for races.");
        expect(session.request.access.readOnly).toBeUndefined();
        expect(w.task(task.id)).toMatchObject({ state: "working", step: "review" });
        expect(await refused(lead, "open_review", { task: task.id, text: "look" })).toContain(`${task.id}-4`);

        findsMajor(session);
        const fix = await w.adapter.session();
        expect(fix.request.prompt).toContain("It loses data.");
        const read = await ok(lead, "read_task", { task: task.id });
        expect(read.links).toMatchObject([
          { kind: "code" },
          { kind: "check" },
          { number: 3, kind: "review", state: "passed", reviewTaskId: `${task.id}-3`, findings: [MINOR] },
          { number: 4, kind: "review", state: "returned", findings: [{ severity: "major" }] },
        ]);
        expect(read.review).toMatchObject({ id: `${task.id}-4`, state: "done", findings: [{ severity: "major" }] });
      });
    });
  });

  test("before the chain came to its review opens a review beside it, as for any task", async () => {
    await withWorld({ chain: CHAIN }, async (w) => {
      const task = w.open("one");
      const work = await w.adapter.session();
      commitFile(work.request.cwd, "a.txt");
      await withLead(w, async (lead) => {
        const opened = await ok(lead, "open_review", { task: task.id, text: "An early look." });
        const early = w.task(String(opened.task));
        expect(early.reviewAutomatic).toBeUndefined();
        expect(w.links(task.id)).toEqual(["1 code open"]);
      });
    });
  });
});

describe("a server killed during a chain's review", () => {
  /** Kills a real server during the review, lets the test change what it stored, and opens the next one. */
  async function afterKill(
    change: (store: ReturnType<typeof openStore>, chain: Task, review: Task) => void,
    run: (w: World, id: string) => Promise<void>,
  ): Promise<void> {
    const root = await tempRoot();
    makeChainProject(root, { chain: CHAIN });
    const child = Bun.spawn({
      cmd: [process.execPath, join(import.meta.dir, "../fixtures/chain-review-child.ts"), root],
      stdout: "inherit",
      stderr: "inherit",
    });
    try {
      await waitForFile(join(root, "reached"));
    } finally {
      child.kill("SIGKILL");
      await child.exited;
    }
    const id = readFileSync(join(root, "reached"), "utf8");
    const store = openStore({ path: join(root, "store.sqlite"), follow: false });
    const chain = readTask(store, id);
    const review = readTask(store, `${id}-3`);
    if (chain === undefined || review === undefined) throw new Error("the stored tasks are missing");
    change(store, chain, review);
    store.close();
    const w = openChainWorld(root);
    try {
      await run(w, id);
    } finally {
      await w.close();
    }
  }

  const withoutReview = (chain: Task): Task => ({
    ...chain,
    links: chain.links?.map((link) =>
      link.number === 3 ? { ...link, reviewTaskId: undefined, commit: undefined } : link),
  });
  const queued = (review: Task): Task => ({ ...review, state: "queued", step: undefined, agent: undefined });
  const oneReview = (w: World): void =>
    expect(w.runner.tasks.list().filter((item) => item.review !== undefined)).toHaveLength(1);

  for (const { when, change } of [
    { when: "while it runs", change: () => undefined },
    {
      when: "before its link named it",
      change: (store: ReturnType<typeof openStore>, chain: Task, review: Task) => {
        saveTask(store, queued(review), "test:before-named");
        saveTask(store, withoutReview(chain), "test:before-named");
      },
    },
    {
      when: "before it was opened",
      change: (store: ReturnType<typeof openStore>, chain: Task, review: Task) => {
        store.remove("task", review.id, "test:before-opened");
        saveTask(store, withoutReview(chain), "test:before-opened");
      },
    },
  ]) test(`${when} goes on with the same link and one review`, async () => {
    await afterKill(change, async (w, id) => {
      const review = await w.adapter.session();
      expect(w.links(id)).toEqual(["1 code passed", "2 check passed", "3 review open"]);
      expect(w.task(id).links?.[2]?.reviewTaskId).toBe(`${id}-3`);
      oneReview(w);
      findsNothing(review);
      await w.done(id);
      expect(w.links(id)).toEqual(["1 code passed", "2 check passed", "3 review passed"]);
    });
  });

  test("an earlier review that ended does not end the link that waits for its own", async () => {
    await afterKill(
      (store, chain, review) => {
        store.remove("task", review.id, "test:before-opened");
        saveTask(store, { ...review, id: "0-earlier", state: "closed", step: undefined, agent: undefined }, "test:earlier");
        saveTask(store, withoutReview(chain), "test:before-opened");
      },
      async (w, id) => {
        findsNothing(await w.adapter.session());
        await w.done(id);
        expect(w.links(id)).toEqual(["1 code passed", "2 check passed", "3 review passed"]);
      },
    );
  });

  test("a review stored before reviews were links ends its chain by the old path", async () => {
    await afterKill(
      (store, chain, review) => {
        store.remove("task", review.id, "test:old-shape");
        saveTask(store, { ...queued(review), id: "old-review" }, "test:old-shape");
        const links = chain.links?.map((link) => (link.number === 3 ? { ...link, reviewTaskId: "old-review" } : link));
        saveTask(store, { ...chain, links }, "test:old-shape");
      },
      async (w, id) => {
        findsNothing(await w.adapter.session());
        await w.done(id);
        expect(w.links(id)).toEqual([
          "1 code passed", "2 check passed", "3 review stoppedByRestart", "4 review passed",
        ]);
        expect(w.task(id).links?.[3]?.reviewTaskId).toBe("old-review");
        oneReview(w);
      },
    );
  });

  test("a chain stored as waiting after a clean review still waits for the person", async () => {
    await afterKill(
      (store, chain, review) => {
        saveTask(store, { ...review, state: "done", step: undefined, agent: undefined, findings: [], reviewHandled: true }, "test:old-wait");
        const links = chain.links?.map((link) =>
          link.number === 3 ? { ...link, state: "passed" as const, endedAt: link.startedAt } : link);
        saveTask(
          store,
          { ...chain, state: "pending", step: undefined, reason: "review is clean", links, chainRun: { position: 3, rounds: 0, news: 1 } },
          "test:old-wait",
        );
      },
      async (w, id) => {
        // Another task going all the way shows that the server looked at every stored one.
        const other = w.open("two");
        commits(await w.adapter.session(), "b.txt", "Written.");
        findsNothing(await w.adapter.session());
        await w.done(other.id);
        expect(w.task(id)).toMatchObject({ state: "pending", reason: "review is clean", accepted: false });
        w.accept(id);
        await w.done(id);
      },
    );
  });

  test("a chain stored waiting for its review to open gets it by the old path", async () => {
    await afterKill(
      (store, chain, review) => {
        store.remove("task", review.id, "test:old-shape");
        saveTask(
          store,
          { ...chain, state: "pending", step: undefined, reason: "waiting for you to accept the task", links: chain.links?.slice(0, 2) },
          "test:old-shape",
        );
      },
      async (w, id) => {
        const review = await w.adapter.session();
        expect(w.links(id).at(-1)).toBe("3 review open");
        expect(w.task(id).links?.[2]?.reviewTaskId).not.toStartWith(`${id}-`);
        findsNothing(review);
        await w.done(id);
        oneReview(w);
      },
    );
  });
});
