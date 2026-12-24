/**
 * The chat of an opened page, for both apps and free of any view: the chat as read, then live from its stream
 * (./chatstate.ts), the task's detail, and what the person sends, stops, chooses and takes back, with what each
 * refusal says. Every read that ends after the page was left is dropped. Each app gives its own signals.
 */
import type { ChatEvent, MessageReceipt, OperadClient, StreamEvent, TaskDetail, TaskSummary } from "../api/operad-api";
import { outgoing, replyRuns, turnStartIn, type Chip } from "./botfield";
import { changeOf, chatRefusalLine, type MenuList } from "./botmenu";
import { touchesModels, type Change } from "./changes";
import { draftToSend, withSent } from "./chatpage";
import { applyEvent, chatView, followChat, withEarlier, withoutWaiting, withSettings, withWaiting, type ChatView, type FollowState } from "./chatstate";
import { perFrame, type PerFrame, type Schedule } from "./frames";
import { messageOf } from "./host";
import { takeForSend, type FieldValue } from "./sendfield";
import { waitingForTask } from "./tasks";
import { WORDS } from "./words";

/** A signal of an app's views. */
export interface Cell<T> {
  (): T;
  set(value: T): void;
  update(change: (now: T) => T): void;
}

/** How an app's views make signals. */
export interface Cells {
  signal<T>(value: T): Cell<T>;
  computed<T>(read: (previous: T | undefined) => T): () => T;
  untracked<T>(read: () => T): T;
}

export type DetailLoad =
  | { readonly state: "loading" }
  | { readonly state: "loaded"; readonly value: TaskDetail }
  | { readonly state: "failed"; readonly message: string };

/** How many messages the page reads at first, and each time it reads older ones. */
export const CHAT_PAGE = 40;

/** The next display frame. */
export const nextFrame: Schedule = (run) => {
  const id = requestAnimationFrame(() => run());
  return () => cancelAnimationFrame(id);
};

export interface ChatSessionOptions {
  /** When the stream's events are shown: the next display frame, unless a test brings its own. */
  readonly schedule?: Schedule | undefined;
  /** A question of this chat ended (answered here or elsewhere). */
  readonly onQuestionEnd?: (question: string) => void;
  /** The chat's own task, each time the chat is read or changes: the chips can show it. */
  readonly onTask?: (task: TaskSummary) => void;
  /** Each answer of the task's detail. */
  readonly onDetail?: (detail: TaskDetail) => void;
  /** Whether the page shows the task's reports and result: they are then read again when one may have come. */
  readonly reports?: boolean;
  readonly onConnectionChange?: (state: FollowState) => void;
  readonly onRefusal?: (line: string) => void;
  /** A message leaves the field now. */
  readonly onSending?: () => void;
  /** Whether leaving the page also ends the request of a reply being sent. */
  readonly abortSend?: boolean;
  /** The text and the files of a bot's message field, kept by chat. */
  readonly held?: () => { readonly text: FieldValue<string>; readonly chips: FieldValue<readonly Chip[]> };
}

/** What a send came to. */
export type Sent =
  | { readonly kind: "sent" }
  /** The reply went to another task's chat (a reply to a done task opens a new one). */
  | { readonly kind: "moved"; readonly receipt: MessageReceipt }
  | { readonly kind: "refused" }
  | { readonly kind: "dropped" };

/** The parts of a task's detail a page shows: what differs elsewhere (the state, the time of the last change) changes nothing shown. */
function shownOfDetail(detail: TaskDetail, reports: boolean): unknown {
  const { check, review, links, chain, mayAccept, folder, brief, instructions, instructionMessages, createdAt } = detail;
  return { check, review, links, chain, mayAccept, folder, brief, instructions, instructionMessages, createdAt, ...(reports ? { reports: detail.reports, result: detail.result } : {}) };
}

// Whether an event can stand for a new report: the server sends no event of its own for one, so the task is read
// again when the agent's report call ends, and when a message arrives.
function mayHaveReported(event: ChatEvent): boolean {
  if (event.type === "message") return true;
  return event.type === "item" && event.item.kind === "tool" && event.item.name.endsWith("report_on_task") && event.item.result !== "running";
}

export class ChatSession {
  readonly view: Cell<ChatView | undefined>;
  readonly detail: Cell<DetailLoad>;
  /** The tasks that wait for this one. */
  readonly dependents: Cell<readonly TaskSummary[]>;
  readonly failure: Cell<string | undefined>;
  readonly live: Cell<FollowState>;
  /** The refusal of the last thing asked, in the server's words. */
  readonly refusal: Cell<string | undefined>;
  readonly sending: Cell<boolean>;
  /** A line after a send or a call that changed what the task does. */
  readonly status: Cell<string | undefined>;
  /** The Stop of the reply is asked for and not yet answered. */
  readonly stopping: Cell<boolean>;
  /** The message a stop ended the reply to: its reply is over, and Stop is a send button again. */
  readonly stoppedAt: Cell<string | undefined>;
  /** Whether a reply runs now in a bot's chat. */
  readonly running: () => boolean;
  /** When a turn that runs in a chat with no task began, on the app's clock: the moment it was first seen to run. */
  readonly turnStartedAt: () => number | null;

  private readonly stop = new AbortController();
  /** The read of older messages under way. */
  private reading: Promise<void> | undefined;
  private readonly events: PerFrame<StreamEvent<ChatEvent>>;
  /** Counts the reads and choices of the chat's settings: only the newest one's answer is shown. */
  private settingsAsked = 0;
  /** A list may have arrived while the chat was still being read. */
  private settingsStale = false;

  constructor(
    private readonly cells: Cells,
    readonly client: OperadClient,
    readonly chat: string,
    private readonly options: ChatSessionOptions = {},
  ) {
    this.view = cells.signal<ChatView | undefined>(undefined);
    this.detail = cells.signal<DetailLoad>({ state: "loading" });
    this.dependents = cells.signal<readonly TaskSummary[]>([]);
    this.failure = cells.signal<string | undefined>(undefined);
    this.live = cells.signal<FollowState>("live");
    this.refusal = cells.signal<string | undefined>(undefined);
    this.sending = cells.signal(false);
    this.status = cells.signal<string | undefined>(undefined);
    this.stopping = cells.signal(false);
    this.stoppedAt = cells.signal<string | undefined>(undefined);
    this.running = cells.computed((): boolean => {
      const now = this.view();
      return now !== undefined && now.kind === "bot" && replyRuns(now, this.stoppedAt());
    });
    this.turnStartedAt = cells.computed((previous: number | null | undefined): number | null => {
      const now = this.view();
      return now === undefined ? null : turnStartIn(this.chat, now, this.stoppedAt(), previous, Date.now());
    });
    // The stream's events that arrive together are one change of the view, once per frame.
    this.events = perFrame<StreamEvent<ChatEvent>>(
      (arrived) => this.change((now) => arrived.reduce(applyEvent, now)),
      options.schedule ?? nextFrame,
    );
    this.load();
  }

  /**
   * Whether an event can follow the making of the task's folder: a round's folder may be made after the task's last
   * event, and the message the round is given comes next. Only while the task works and no folder is named.
   */
  private mayHaveFolder(event: ChatEvent): boolean {
    const detail = this.cells.untracked(this.detail);
    return event.type === "message" && this.cells.untracked(this.view)?.task?.state === "working" && detail.state === "loaded" && detail.value.folder === undefined;
  }

  /** The page was left: nothing that ends after this is shown. */
  dispose(): void {
    this.stop.abort();
    this.events.stop();
  }

  get aborted(): boolean {
    return this.stop.signal.aborted;
  }

  /** Ends with the page: what a page's own requests give the client. */
  get signal(): AbortSignal {
    return this.stop.signal;
  }

  change(next: (now: ChatView) => ChatView): void {
    this.view.update((now) => (now === undefined ? now : next(now)));
    this.noteOwnTask();
  }

  private noteOwnTask(): void {
    const task = this.cells.untracked(this.view)?.task;
    if (task !== undefined) this.options.onTask?.(task);
  }

  /** A refusal: its line under the field; what was asked stays as it was. */
  refuse(error: unknown, line: string = chatRefusalLine(error)): void {
    if (this.aborted) return;
    this.refusal.set(line);
    this.options.onRefusal?.(line);
  }

  /** Reads the chat, then follows its stream from the read's last event id; the stream reconnects with the last id it saw. */
  load(): void {
    this.failure.set(undefined);
    const stop = this.stop.signal;
    void this.client.readChat(this.chat, { limit: String(CHAT_PAGE) }, stop).then(
      (read) => {
        if (stop.aborted) return;
        this.view.set(chatView(read));
        this.noteOwnTask();
        if (this.settingsStale) void this.readSettings();
        if (read.task !== undefined) this.loadDetail(read.task.id);
        void followChat({
          client: this.client,
          chat: this.chat,
          from: read.lastEventId,
          // A server that tells of waiting messages sends their events to a client that asks.
          ...(read.waiting === undefined ? {} : { include: "waiting" as const }),
          signal: stop,
          onEvent: (event) => {
            this.events.push(event);
            if (event.data.type === "question-end") {
              this.options.onQuestionEnd?.(event.data.question);
              // An answer may have set the chat's access ("Allow all in this chat"), in this app or in another.
              void this.readSettings();
            }
            if (event.data.type === "task") this.loadDetail(event.data.task.id);
            else if (read.task !== undefined && ((this.options.reports === true && mayHaveReported(event.data)) || this.mayHaveFolder(event.data))) this.loadDetail(read.task.id);
          },
          onState: (state) => {
            this.live.set(state);
            this.options.onConnectionChange?.(state);
          },
        });
      },
      (error: unknown) => {
        if (!stop.aborted) this.failure.set(messageOf(error));
      },
    );
  }

  /**
   * Reads the messages before those the page holds, when the server left some out: the next few, or all of
   * them for a page that goes to a place among them. A read that fails changes nothing: the next ask tries again.
   */
  readEarlier(all = false): Promise<void> {
    // One read at a time; one that wants everything goes on after the one under way.
    if (this.reading !== undefined) return all ? this.reading.then(() => this.readEarlier(true)) : this.reading;
    const now = this.cells.untracked(this.view);
    const first = now?.messages[0];
    if (now?.earlier !== true || first === undefined || this.aborted) return Promise.resolve();
    this.reading = this.client
      .readChat(this.chat, { before: first.id, ...(all ? {} : { limit: String(CHAT_PAGE) }) }, this.stop.signal)
      .then(
        (read) => {
          if (!this.aborted) this.change((held) => withEarlier(held, read));
        },
        () => undefined,
      )
      .finally(() => {
        this.reading = undefined;
      });
    return this.reading;
  }

  /** The app's change stream said something: what the model menu offers is read again when a list may have arrived. */
  changed(change: Change): void {
    if (touchesModels(change)) void this.readSettings();
  }

  /** Reads what the chat runs with and offers; its messages come from its own stream. A chat with no choices is left alone. */
  private async readSettings(): Promise<void> {
    const now = this.cells.untracked(this.view);
    this.settingsStale = now === undefined;
    if (now?.settings === undefined) return;
    const asked = ++this.settingsAsked;
    try {
      // One message is enough: the settings are the chat's, whichever of its messages come with them.
      const { settings } = await this.client.readChat(this.chat, { limit: "1" }, this.stop.signal);
      if (this.aborted || asked !== this.settingsAsked || settings === undefined) return;
      // An answer that offers the same draws nothing again.
      if (JSON.stringify(this.cells.untracked(this.view)?.settings) !== JSON.stringify(settings)) this.change((view) => withSettings(view, settings));
    } catch {
      // The menu stays as it is.
    }
  }

  /** Reads the task's detail and the tasks that wait for it; an answer that differs only in what the page does not show changes nothing. */
  loadDetail(taskId: string): void {
    const stop = this.stop.signal;
    const reports = this.options.reports === true;
    if (this.detail().state === "failed") this.detail.set({ state: "loading" });
    void this.client.readTask(taskId, stop).then(
      (read) => {
        if (stop.aborted) return;
        this.options.onDetail?.(read);
        const shown = this.cells.untracked(this.detail);
        if (shown.state === "loaded" && JSON.stringify(shownOfDetail(shown.value, reports)) === JSON.stringify(shownOfDetail(read, reports))) return;
        this.detail.set({ state: "loaded", value: read });
      },
      (error: unknown) => {
        if (!stop.aborted) this.detail.set({ state: "failed", message: messageOf(error) });
      },
    );
    void this.client.listTasks({ state: ["queued"] }, stop).then(
      (list) => {
        if (stop.aborted) return;
        const waiting = waitingForTask(taskId, list?.tasks ?? []);
        if (JSON.stringify(this.cells.untracked(this.dependents)) !== JSON.stringify(waiting)) this.dependents.set(waiting);
      },
      () => undefined,
    );
  }

  /** The task as a call changed it: the page shows it and reads its detail again. */
  taskChanged(task: TaskSummary): void {
    this.status.set(undefined);
    this.change((now) => ({ ...now, task }));
    this.loadDetail(task.id);
  }

  /** Sends the person's message: it leaves the field at once, and comes back if the server does not take it. */
  async send(draft: FieldValue<string>, composing: boolean): Promise<Sent> {
    const text = draftToSend(draft(), composing);
    if (text === undefined || this.sending()) return { kind: "dropped" };
    this.options.onSending?.();
    this.sending.set(true);
    this.refusal.set(undefined);
    const before = this.view();
    const wasPending = before?.task?.state === "pending";
    const agent = before?.agent ?? WORDS.agent;
    const putBack = takeForSend(draft);
    try {
      const receipt = await this.client.sendMessage(this.chat, { text }, this.options.abortSend === true ? this.stop.signal : undefined);
      if (this.aborted) return { kind: "dropped" };
      if (receipt.chat !== this.chat) return { kind: "moved", receipt };
      const sent = receipt.message;
      if (sent !== undefined) this.change((now) => withSent(now, sent));
      if (wasPending) this.status.set(WORDS.sentWorkingAgain(agent));
      return { kind: "sent" };
    } catch (error) {
      putBack();
      if (this.aborted) return { kind: "dropped" };
      this.refuse(error);
      return { kind: "refused" };
    } finally {
      this.sending.set(false);
    }
  }

  /** Sends a bot's message: the text and the files kept of this chat's field, as `send` does, whether the page is left or not. */
  async sendBot(composing: boolean): Promise<Sent> {
    const held = this.options.held?.();
    if (held === undefined || this.cells.untracked(this.view) === undefined) return { kind: "dropped" };
    const out = outgoing(held.text(), composing, held.chips());
    if (out === undefined || this.sending()) return { kind: "dropped" };
    this.options.onSending?.();
    this.sending.set(true);
    this.refusal.set(undefined);
    const putBack = takeForSend(held.text, held.chips, out.uploads);
    try {
      const receipt = await this.client.sendMessage(this.chat, {
        ...(out.text === undefined ? {} : { text: out.text }),
        ...(out.uploads.length === 0 ? {} : { uploads: out.uploads }),
      });
      if (this.aborted) return { kind: "dropped" };
      if (receipt.chat !== this.chat) return { kind: "moved", receipt };
      const sent = receipt.message;
      if (sent !== undefined) this.change((now) => withSent(now, sent));
      // A message sent while a reply runs waits: it is shown above the field.
      const waits = receipt.waiting;
      if (waits !== undefined) this.change((now) => withWaiting(now, waits));
      return { kind: "sent" };
    } catch (error) {
      putBack();
      if (this.aborted) return { kind: "dropped" };
      this.refuse(error);
      return { kind: "refused" };
    } finally {
      this.sending.set(false);
    }
  }

  /** /reflect: asks the server to start reflecting on the bot's recent chats; a refusal is shown under the field. */
  async reflect(): Promise<void> {
    const now = this.cells.untracked(this.view);
    if (now === undefined || now.kind !== "bot") return;
    this.refusal.set(undefined);
    try {
      await this.client.startReview(now.owner, this.stop.signal);
    } catch (error) {
      this.refuse(error);
    }
  }

  /** Stops the reply that runs: one ask at a time, and once it is answered the reply is over. */
  async stopReply(): Promise<void> {
    if (this.stopping()) return;
    this.stopping.set(true);
    this.refusal.set(undefined);
    try {
      await this.client.stopChat(this.chat, this.stop.signal);
      const last = this.cells.untracked(this.view)?.messages.at(-1);
      if (last !== undefined) this.stoppedAt.set(last.id);
    } catch (error) {
      this.refuse(error, messageOf(error));
    } finally {
      this.stopping.set(false);
    }
  }

  /** A choice of the agent, model, effort or access holds for this chat only; the page then shows what the server says it runs with. */
  async choose(list: MenuList, value: string | null): Promise<void> {
    this.refusal.set(undefined);
    try {
      const settings = await this.client.changeChatSettings(this.chat, changeOf(list, value), this.stop.signal);
      // A read of the settings made before this answer may be older than the choice.
      this.settingsAsked += 1;
      if (!this.aborted) this.change((now) => withSettings(now, settings));
    } catch (error) {
      this.refuse(error);
    }
  }

  /** What a waiting message's buttons ask; each says whether it was done, and a refusal is the server's line under the field. */
  async editWaiting(id: string, text: string): Promise<boolean> {
    this.refusal.set(undefined);
    try {
      const changed = await this.client.changeWaiting(this.chat, id, { text }, this.stop.signal);
      if (!this.aborted) this.change((now) => (now.waiting === undefined ? now : { ...now, waiting: now.waiting.map((one) => (one.id === id ? changed : one)) }));
      return true;
    } catch (error) {
      this.refuse(error);
      return false;
    }
  }

  async withdrawWaiting(id: string): Promise<boolean> {
    this.refusal.set(undefined);
    try {
      await this.client.withdrawWaiting(this.chat, id, this.stop.signal);
      if (!this.aborted) this.change((now) => withoutWaiting(now, id));
      return true;
    } catch (error) {
      this.refuse(error);
      return false;
    }
  }

  async sendWaiting(id: string): Promise<boolean> {
    this.refusal.set(undefined);
    try {
      const receipt = await this.client.sendWaiting(this.chat, id, this.stop.signal);
      // Sent, it is one of the chat's messages; if the agent could not take it now, it stays waiting.
      if (receipt.sent && !this.aborted) this.change((now) => withSent(now, receipt.message));
      return receipt.sent;
    } catch (error) {
      this.refuse(error);
      return false;
    }
  }
}
