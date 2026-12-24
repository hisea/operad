// The settings page's Worker nodes section: the worker nodes that joined the
// paired server, each online or not and when it was last seen, and Remove,
// which deletes the node's key on the server and drops its connection at once.
// The list is read when the page opens, when the stream reconnects, and after
// a removal; a server that does not know the route leaves the section out.
import { OperadApiError, type OperadClient, type WorkerNode } from "../api/operad-api";
import { Answers } from "./changes";
import { messageOf } from "./host";
import { ago } from "./steps";
import { cleanLine, cleanName } from "./untrusted";
import { WORDS } from "./words";

/** One row: the node's name, its state and the line under it. */
export interface NodeRow {
  readonly name: string;
  readonly online: boolean;
  readonly line: string;
}

/** What the section draws. */
export interface NodesView {
  /** The rows, by name; undefined until the server answered. */
  readonly rows: readonly NodeRow[] | undefined;
  /** The name being removed: its button takes no press. */
  readonly removing: string | undefined;
  /** The server's line for a removal it refused, as it came. */
  readonly refusal: string | undefined;
}

/** The part of the client the section uses. */
export type NodesClient = Pick<OperadClient, "listWorkerNodes" | "removeWorkerNode">;

/**
 * A node's row: "Online" while it is connected, "Last seen 5m ago" once it is
 * not, or "Offline" for one never seen.
 */
export function rowOf(node: WorkerNode, now: number): NodeRow {
  const line = node.online
    ? WORDS.online
    : node.lastSeenAt === undefined
      ? WORDS.offline
      : WORDS.lastSeen(ago(now, node.lastSeenAt));
  return { name: cleanName(node.name), online: node.online, line };
}

/** The section's state for the server in use. */
export class WorkerNodes {
  private view: NodesView = { rows: undefined, removing: undefined, refusal: undefined };
  private nodes: readonly WorkerNode[] = [];
  private readonly answers = new Answers();
  /** Told when the server does not know the route. */
  missing: () => void = () => undefined;

  constructor(
    private readonly client: NodesClient,
    private readonly onChange: (view: NodesView) => void,
    private readonly now: () => number = Date.now,
  ) {}

  current(): NodesView {
    return this.view;
  }

  private set(next: Partial<NodesView>): void {
    this.view = { ...this.view, ...next };
    this.onChange(this.view);
  }

  private show(): void {
    this.set({ rows: this.nodes.map((node) => rowOf(node, this.now())) });
  }

  /**
   * Reads the list. A server that does not know the route, or a read that
   * failed, the network's failure included, leaves the list as it was: the
   * page calls this without waiting, so it never rejects.
   */
  async read(): Promise<void> {
    const ticket = this.answers.ticket();
    try {
      const listed = await this.client.listWorkerNodes();
      if (!this.answers.accept(ticket)) return;
      this.nodes = listed.nodes;
      this.show();
    } catch (error) {
      // A server that does not know the route has no node. After any other failure the list stays as it was, and the
      // next open or reconnection reads it again.
      if (error instanceof OperadApiError && error.status === 404 && this.answers.accept(ticket)) this.missing();
    }
  }

  /** Removes a node; the list is read again whatever the answer. */
  async remove(name: string): Promise<void> {
    if (this.view.removing !== undefined) return;
    this.set({ removing: name, refusal: undefined });
    try {
      await this.client.removeWorkerNode(name);
      this.nodes = this.nodes.filter((node) => node.name !== name);
      this.set({ removing: undefined });
      this.show();
    } catch (error) {
      this.set({ removing: undefined, refusal: cleanLine(messageOf(error)) });
    }
    await this.read();
  }
}
