// The app's connection to its server, as the pages see it: a client and a
// state, never how bytes travel (./ports.ts). It pairs, holds the inbox the
// Inbox page and the tab's mark share, follows the change stream, reads
// again when the app comes back, and forgets the pairing when the server
// refuses the token.
import { signal } from "nsh";
import type { BotList, Inbox, OperadClient, Owner, ProjectList, WikiNotes } from "../../desktop/src/api/operad-api";
import { ChangeHub, CoalescedRead, touchesInbox, touchesProjects, type ReadClock } from "../../desktop/src/logic/changes";
import { HeldInbox } from "../../desktop/src/logic/heldinbox";
import type { PairInput, ServerState } from "../../desktop/src/logic/host";
import { Session, type SessionPorts } from "../../desktop/src/logic/session";
import { QuestionDrafts } from "./drafts";
import { changedHeld, forgetEnded, forgetTasks, heldClient, openChats } from "../../desktop/app/taskbook";
import { Feed, READ_MS } from "./feed";
import { unauthorizedFetch } from "../../desktop/src/logic/unauthorized";

/** What the connection needs besides the session's ports: to forget a pairing. */
export interface ConnectionPorts extends SessionPorts {
  readonly forget: (address: string | undefined) => Promise<void>;
  /** The app's own tailnet node, when there is one: a request to its addresses may first wait for it to start. */
  readonly node?: {
    /** Whether a request to this address goes through the node. */
    readonly through: (address: string) => boolean;
    readonly running: () => boolean;
    /** Calls back whenever the node's state changes; returns the way to stop. */
    readonly onChange: (listener: () => void) => () => void;
    /** The pairing is gone: the node stops, and the person's on/off choice stays. */
    readonly stopForUnpair?: () => void;
    /** A pairing begins: a node the person has on starts again. */
    readonly startForPairing?: () => void;
  };
}

/** The clock reads and retries wait on: nsh's timers, which `nsh test` moves by hand. */
export const clock: ReadClock = {
  setTimeout: (tick, ms) => setTimeout(tick, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** How long to wait before asking a server again that did not answer when the app opened, by attempt; the last repeats. */
/** How long the first attempt may take before the pages say "Reconnecting…". */
export const LINE_AFTER_MS = 1_000;
/** How long an attempt to reach the server may take (from when the node runs, for a tailnet address) before it counts as not answered. */
export const ATTEMPT_MS = READ_MS;

export const RETRY_MS: readonly number[] = [2_000, 5_000, 15_000];

export class Connection {
  /** Where the app stands with its server; undefined until it has looked at what is saved. */
  readonly state = signal<ServerState | undefined>(undefined);
  /** The generated client for the server in use; undefined when there is none. */
  readonly client = signal<OperadClient | undefined>(undefined);
  /** The app is paired but its server did not answer yet: the pages show what they have, with "Reconnecting…". */
  readonly waiting = signal(false);
  /** The app is paired and its first attempt to reach the server is under way: the pages show what they have. */
  readonly opening = signal(false);
  /** The change stream is live (true until it fails). */
  readonly live = signal(true);
  /** The inbox the app holds: what the Inbox page lists and the tab's mark counts. */
  readonly inbox = signal<Inbox>({ items: [] });
  /** The server has answered for the inbox since the app connected to it. */
  readonly loaded = signal(false);
  readonly changes = new ChangeHub();
  /** What the person half-wrote for the questions of this server. */
  readonly drafts = new QuestionDrafts();
  /** The server in use, as the person gave it (its address); undefined when none. */
  readonly address = signal<string | undefined>(undefined);
  /** The projects and the bots of the server: the names of the groups, and the Projects and Bots pages. */
  readonly projects: Feed<ProjectList>;
  readonly bots: Feed<BotList>;
  /** The notes of the wiki: read when one of its pages is shown (./wiki.tsx), and again after a reconnect. */
  readonly wikiNotes: Feed<WikiNotes>;
  /** How many wiki pages are in view: the notes are read only while one is. */
  private wikiViews = 0;

  private readonly session: Session;
  private readonly held: HeldInbox;
  private readonly inboxRead: CoalescedRead;
  /** The server in use. */
  private url: string | undefined;
  // The server the drafts were written for: a refusal and a pairing with the same one keeps them; another server never shows them.
  private draftsFor: string | undefined;
  /** Counts connects and sign-outs: an answer of an earlier one is dropped. */
  private generation = 0;
  private stopFollowing: (() => void) | undefined;
  /** A forget still under way: a pairing waits for it, or it would be undone by the next one. */
  private forgetting: Promise<void> = Promise.resolve();
  /** The tasks the chips of a chat show that a change named: read again, one read at a time. */
  private readonly chipsChanged = new Set<string>();
  private readonly chipsRead: CoalescedRead;
  private retryTimer: unknown;
  private attempts = 0;
  private lineTimer: unknown;
  /** The attempt to reach the server that is under way: `abort` ends its request, `release` only stops its limit. */
  private attempt: { readonly abort: () => void; readonly release: () => void } | undefined;

  constructor(
    private readonly ports: ConnectionPorts,
    private readonly timers: ReadClock = clock,
  ) {
    this.session = new Session({ ...ports, fetch: (url, init) => {
        // A 401 counts only for the connection that issued the request: a late one from before a new pairing is dropped.
        const issued = this.generation;
        return unauthorizedFetch(ports.fetch, (refusedUrl, message) => {
          if (issued === this.generation) this.refused(refusedUrl, message);
        })(url, init);
      },
    });
    this.held = new HeldInbox((inbox) => this.inbox.set(inbox));
    this.inboxRead = new CoalescedRead(() => this.readInbox(), timers);
    this.changes.subscribe((change) => {
      if (touchesInbox(change)) this.inboxRead.request();
    });
    this.chipsRead = new CoalescedRead(async () => {
      const client = this.client();
      const ids = [...this.chipsChanged];
      this.chipsChanged.clear();
      if (client === undefined) return;
      // The client notes what it reads; a read that fails keeps what is shown.
      await Promise.all(ids.map((id) => client.readTask(id).catch(() => undefined)));
    }, timers);
    this.changes.subscribe((change) => {
      if (change.reconnected) forgetEnded();
      if (openChats.count === 0) return;
      for (const id of changedHeld(change)) this.chipsChanged.add(id);
      if (this.chipsChanged.size > 0) this.chipsRead.request();
    });
    this.changes.onLive = (live) => this.live.set(live);
    this.projects = new Feed(() => this.client()?.listProjects(), () => this.client(), (change) => touchesProjects(change), this.changes, timers);
    this.bots = new Feed(() => this.client()?.listBots(), () => this.client(), (change) => change.reconnected || change.events.some((event) => event.type === "bot"), this.changes, timers);
    this.wikiNotes = new Feed(() => (this.wikiViews > 0 ? this.client()?.listWikiNotes() : undefined), () => this.client(), (change) => change.reconnected && this.wikiViews > 0, this.changes, timers);
  }

  /** A wiki page in view holds the notes list; returns what takes the view back out. */
  holdWikiView(): () => void {
    this.wikiViews += 1;
    return () => {
      this.wikiViews -= 1;
    };
  }

  /** The name of a project or a bot; its id while the lists are not read. */
  ownerName(owner: Owner): string {
    if (owner.type === "project") return this.projects.value()?.projects.find((project) => project.id === owner.id)?.name ?? owner.id;
    return this.bots.value()?.bots.find((bot) => bot.id === owner.id)?.name ?? owner.id;
  }

  /** Opens the app: what is saved, paired again when it has a token. */
  async start(): Promise<void> {
    await this.connect((signal) => this.session.start(false, signal), true);
  }

  /** Pairs with an address and a token; the token is kept only once the server takes it. */
  async pair(input: PairInput): Promise<void> {
    this.ports.node?.startForPairing?.();
    await this.connect(() => this.session.pair(input), false);
  }

  /** The app came back (from the background, or the network did): read again and open the stream again. */
  resume(): void {
    if (this.waiting() || this.opening()) {
      this.retryNow();
      return;
    }
    const client = this.client();
    if (client === undefined || this.state()?.state !== "running") return;
    this.stopFollowing?.();
    this.stopFollowing = this.changes.follow(client);
    this.inboxRead.request();
  }

  /** The node came up: an attempt that hangs or a retry that waits begins again at once. */
  nodeRunning(): void {
    if (this.waiting() || this.opening()) this.retryNow();
  }

  private async connect(start: (signal: AbortSignal | undefined) => Promise<ServerState | undefined>, saved: boolean): Promise<void> {
    this.generation += 1;
    const generation = this.generation;
    this.cancelRetry();
    this.endAttempt();
    await this.forgetting;
    if (generation !== this.generation) return;
    let signal: AbortSignal | undefined;
    if (saved) {
      const address = await this.session.saved();
      if (generation !== this.generation) return;
      if (address !== undefined) {
        this.beginOpening(address);
        signal = this.beginAttempt(address);
      }
    }
    const state = await start(signal);
    if (generation !== this.generation || state === undefined) return;
    this.attempt?.release();
    this.attempt = undefined;
    this.stopFollowing?.();
    this.stopFollowing = undefined;
    // Every task the app reads is noted, for the chips of a chat's text.
    const read = this.session.client();
    const client = read === undefined ? undefined : heldClient(read);
    const url = state.state === "running" ? state.url : undefined;
    // Another server: what the app held of the one before goes at once. The same server again keeps what is held.
    if (url !== undefined && url === this.url) this.held.restart();
    else {
      this.held.reset();
      // The tasks the app holds are the server's: another server's are not these. Opening a page of tasks keeps them.
      forgetTasks();
    }
    const origin = url === undefined ? undefined : new URL(url).origin;
    if (origin !== undefined && origin !== this.draftsFor) {
      this.drafts.clear();
      this.draftsFor = origin;
    }
    this.url = url;
    this.address.set(url);
    this.loaded.set(false);
    this.live.set(true);
    this.client.set(client);
    if (state.state === "running" && client !== undefined) {
      this.attempts = 0;
      this.state.set(state);
      this.waiting.set(false);
      this.endOpening();
      this.stopFollowing = this.changes.follow(client);
      this.projects.reload();
      this.bots.reload();
      await this.readInbox();
      return;
    }
    if (saved && state.state === "unpaired" && state.address !== undefined && state.message !== undefined) {
      // The server refused the saved token: both the token and the address go.
      this.ports.node?.stopForUnpair?.();
      await this.ports.forget(state.address);
      if (generation !== this.generation) return;
      this.waiting.set(false);
    } else if (saved && state.state === "failed" && (await this.ports.readChoice()).kind === "remote") {
      // Paired, but the server does not answer yet: show what the app has and ask again.
      const choice = await this.ports.readChoice();
      if (generation !== this.generation) return;
      this.address.set(choice.kind === "remote" ? choice.address : undefined);
      this.waiting.set(true);
      this.endOpening();
      this.state.set(state);
      this.scheduleRetry();
      return;
    }
    this.waiting.set(false);
    this.endOpening();
    this.state.set(state);
  }

  /** The app is paired: its pages show at once from what is saved, and the line comes only when the first attempt takes long. */
  private beginOpening(address: string): void {
    if (this.opening() || this.waiting()) return;
    this.address.set(address);
    this.opening.set(true);
    this.lineTimer = this.timers.setTimeout(() => {
      this.lineTimer = undefined;
      if (this.opening()) this.waiting.set(true);
    }, LINE_AFTER_MS);
  }

  private endOpening(): void {
    if (this.lineTimer !== undefined) this.timers.clearTimeout(this.lineTimer);
    this.lineTimer = undefined;
    this.opening.set(false);
  }

  /** Limits the attempt: from now, or from when the node runs when the address goes through it. */
  private beginAttempt(address: string): AbortSignal {
    const controller = new AbortController();
    let timer: unknown;
    let stopWatching: (() => void) | undefined;
    const arm = (): void => {
      timer = this.timers.setTimeout(() => controller.abort(), ATTEMPT_MS);
    };
    const node = this.ports.node;
    if (node !== undefined && node.through(address) && !node.running()) {
      stopWatching = node.onChange(() => {
        if (!node.running() || timer !== undefined) return;
        stopWatching?.();
        stopWatching = undefined;
        arm();
      });
    } else arm();
    const release = (): void => {
      if (timer !== undefined) this.timers.clearTimeout(timer);
      timer = undefined;
      stopWatching?.();
      stopWatching = undefined;
    };
    this.attempt = {
      release,
      abort: () => {
        release();
        controller.abort();
      },
    };
    return controller.signal;
  }

  private endAttempt(): void {
    this.attempt?.abort();
    this.attempt = undefined;
  }

  /** The server answered 401 to a request of the paired server: forget the pairing and return to Pair. */
  private refused(url: string, message: string | undefined): void {
    const current = this.url;
    if (current === undefined || this.state()?.state !== "running") return;
    let sameServer = false;
    try {
      sameServer = new URL(url).origin === new URL(current).origin;
    } catch {
      sameServer = false;
    }
    if (!sameServer) return;
    this.leave(current, message);
  }

  /** The person leaves the server: its token and address go, and the app returns to Pair. */
  async unpair(): Promise<void> {
    let address = this.url;
    if (address === undefined && (this.waiting() || this.opening())) {
      const choice = await this.ports.readChoice();
      address = choice.kind === "remote" ? choice.address : undefined;
    }
    if (address === undefined || (this.state()?.state !== "running" && !this.waiting() && !this.opening())) return;
    this.leave(address, undefined);
  }

  private leave(address: string, message: string | undefined): void {
    this.url = undefined;
    this.address.set(undefined);
    this.generation += 1;
    this.cancelRetry();
    this.endAttempt();
    this.endOpening();
    this.stopFollowing?.();
    this.stopFollowing = undefined;
    this.held.reset();
    forgetTasks();
    this.loaded.set(false);
    this.waiting.set(false);
    this.client.set(undefined);
    this.state.set({ state: "unpaired", ...(message === undefined ? {} : { message }) });
    this.ports.node?.stopForUnpair?.();
    this.forgetting = this.ports.forget(address).catch(() => undefined);
  }

  private async readInbox(): Promise<void> {
    const client = this.client();
    if (client === undefined) return;
    const generation = this.generation;
    try {
      await this.held.read(() => client.readInbox());
      if (generation === this.generation) this.loaded.set(true);
    } catch {
      // A read that fails keeps what is shown.
    }
  }

  private scheduleRetry(): void {
    const delay = RETRY_MS[Math.min(this.attempts, RETRY_MS.length - 1)] ?? 15_000;
    this.attempts += 1;
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = undefined;
      void this.start();
    }, delay);
  }

  private retryNow(): void {
    this.cancelRetry();
    void this.start();
  }

  private cancelRetry(): void {
    if (this.retryTimer !== undefined) this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }
}
