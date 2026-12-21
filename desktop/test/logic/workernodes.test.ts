import { describe, expect, test } from "bun:test";
import { OperadApiError, type WorkerNode, type WorkerNodeList } from "../../src/api/operad-api";
import { listedSections } from "../../src/logic/settingspage";
import { rowOf, WorkerNodes, type NodesView } from "../../src/logic/workernodes";

const NOW = 10 * 60_000;

const node = (name: string, extra: Partial<WorkerNode> = {}): WorkerNode => ({
  name,
  fingerprint: "SHA256:abc",
  joinedAt: 0,
  online: false,
  ready: false,
  ...extra,
});

describe("a worker node's row", () => {
  test("says Online with when it was last seen, Last seen … ago, or Offline for one never seen", () => {
    expect(rowOf(node("linux", { online: true, ready: true, lastSeenAt: NOW - 2 * 60_000 }), NOW)).toEqual({ name: "linux", online: true, line: "Online · Last seen 2m ago" });
    expect(rowOf(node("linux", { online: true, ready: true }), NOW)).toEqual({ name: "linux", online: true, line: "Online" });
    expect(rowOf(node("linux", { lastSeenAt: NOW - 5 * 60_000 }), NOW)).toEqual({ name: "linux", online: false, line: "Last seen 5m ago" });
    expect(rowOf(node("linux"), NOW)).toEqual({ name: "linux", online: false, line: "Offline" });
  });
});

describe("the Worker nodes section", () => {
  test("is listed only when a node joined the paired server", () => {
    expect(listedSections(true, false)).toEqual(["language", "theme", "fonts", "tailnet"]);
    expect(listedSections(false, true)).toEqual(["language", "theme", "fonts", "nodes"]);
  });

  test("reads the list, and a removal takes the node away and reads again", async () => {
    let nodes: WorkerNode[] = [node("linux", { online: true, ready: true }), node("mac", { lastSeenAt: NOW - 60_000 })];
    const removed: string[] = [];
    const views: NodesView[] = [];
    const section = new WorkerNodes(
      {
        listWorkerNodes: (): Promise<WorkerNodeList> => Promise.resolve({ nodes }),
        removeWorkerNode: (name: string): Promise<WorkerNode> => {
          removed.push(name);
          const found = nodes.find((item) => item.name === name) ?? node(name);
          nodes = nodes.filter((item) => item.name !== name);
          return Promise.resolve(found);
        },
      },
      (view) => void views.push(view),
      () => NOW,
    );
    await section.read();
    expect(section.current().rows?.map((row) => row.line)).toEqual(["Online", "Last seen 1m ago"]);
    await section.remove("linux");
    expect(removed).toEqual(["linux"]);
    expect(views.some((view) => view.removing === "linux")).toBe(true);
    expect(section.current()).toEqual({ rows: [{ name: "mac", online: false, line: "Last seen 1m ago" }], removing: undefined, refusal: undefined });
  });

  test("a refused removal keeps the node and shows the server's line; a server without the route lists nothing", async () => {
    const section = new WorkerNodes(
      {
        listWorkerNodes: (): Promise<WorkerNodeList> => Promise.resolve({ nodes: [node("linux")] }),
        removeWorkerNode: (): Promise<WorkerNode> => Promise.reject(new OperadApiError(404, "there is no worker node named \"linux\"")),
      },
      () => undefined,
      () => NOW,
    );
    await section.read();
    await section.remove("linux");
    expect(section.current().refusal).toBe("there is no worker node named \"linux\"");
    expect(section.current().rows?.map((row) => row.name)).toEqual(["linux"]);

    const old = new WorkerNodes(
      {
        listWorkerNodes: (): Promise<WorkerNodeList> => Promise.reject(new OperadApiError(404, "there is nothing at this address")),
        removeWorkerNode: (): Promise<WorkerNode> => Promise.reject(new Error("not asked")),
      },
      () => undefined,
    );
    await old.read();
    expect(old.current().rows).toBeUndefined();
  });

  test("a network failure of the read, alone or after a removal, does not reject and keeps the list", async () => {
    let fail = false;
    const section = new WorkerNodes(
      {
        listWorkerNodes: (): Promise<WorkerNodeList> => (fail ? Promise.reject(new TypeError("fetch failed")) : Promise.resolve({ nodes: [node("linux")] })),
        removeWorkerNode: (): Promise<WorkerNode> => Promise.reject(new TypeError("fetch failed")),
      },
      () => undefined,
      () => NOW,
    );
    await section.read();
    fail = true;
    await section.read();
    expect(section.current().rows?.map((row) => row.name)).toEqual(["linux"]);
    await section.remove("linux");
    expect(section.current().refusal).toBe("fetch failed");
    expect(section.current().rows?.map((row) => row.name)).toEqual(["linux"]);
  });
});
