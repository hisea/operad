// The chat of an opened page, free of any view: the chat as read, then live
// from its stream (desktop/src/logic/chatstate.ts, as it is), the task's
// detail, and what the person sends and answers. Every read that ends after
// the page was left is dropped.
import { computed, signal, untracked } from "nsh";
import type { Answer, ChatEvent, MessageReceipt, OperadClient, Question, StreamEvent, TaskDetail, TaskSummary } from "../../desktop/src/api/operad-api";
import { outgoing, replyRuns, turnStartIn } from "../../desktop/src/logic/botfield";
import { takeForSend, type FieldValue } from "../../desktop/src/logic/sendfield";
import { changeOf, chatRefusalLine, type MenuList } from "../../desktop/src/logic/botmenu";
import { draftToSend, withSent } from "../../desktop/src/logic/chatpage";
import { applyEvent, chatView, followChat, rememberAnswer, withoutWaiting, withSettings, withWaiting, type ChatView, type FollowState } from "../../desktop/src/logic/chatstate";
import { perFrame, type PerFrame, type Schedule } from "../../desktop/src/logic/frames";
import { messageOf } from "../../desktop/src/logic/host";
import { answerFor, waitingForTask } from "../../desktop/src/logic/tasks";
import { WORDS } from "../../desktop/src/logic/words";
import { noteTasks } from "../../desktop/app/taskbook";
import { heldOf } from "./files";

export type DetailLoad =
  | { readonly state: "loading" }
  | { readonly state: "loaded"; readonly value: TaskDetail }
  | { readonly state: "failed"; readonly message: string };

/** The next display frame. */
export const nextFrame: Schedule = (run) => {
  const id = requestAnimationFrame(() => run());
  return () => cancelAnimationFrame(id);
};

/** The parts of a task's detail the page shows: what differs elsewhere changes nothing shown. */
function shownOfDetail(detail: TaskDetail): unknown {
  const { check, review, links, chain, mayAccept, brief, instructions, instructionMessages, createdAt, reports, result } = detail;
  return { check, review, links, chain, mayAccept, brief, instructions, instructionMessages, createdAt, reports, result };
}

// Whether an event can stand for a new report: the server sends no event of its own for one, so the task is read
// again when the agent's report call ends, and when a message arrives.
function mayHaveReported(event: ChatEvent): boolean {
  if (event.type === "message") return true;
  return event.type === "item" && event.item.kind === "tool" && event.item.name.endsWith("report_on_task") && event.item.result !== "running";
}

export interface ChatSessionOptions {
  /** When the stream's events are shown: the next display frame, unless a test brings its own. */
  readonly schedule?: Schedule;
  /** A question of this chat ended (answered here or elsewhere). */
  readonly onQuestionEnd?: (question: string) => void;
}

/** What a send came to. */
export type Sent =
  | { readonly kind: "sent" }
  /** The reply went to another task's chat (a reply to a done task opens a new one). */
  | { readonly kind: "moved"; readonly receipt: MessageReceipt }
  | { readonly kind: "refused" }
  | { readonly kind: "dropped" };

export class ChatSession {
  readonly view = signal<ChatView | undefined>(undefined);
  readonly detail = signal<DetailLoad>({ state: "loading" });
  /** The tasks that wait for this one. */
  readonly dependents = signal<readonly TaskSummary[]>([]);
  readonly failure = signal<string | undefined>(undefined);
  readonly live = signal<FollowState>("live");
  /** The refusal of the last send, in the server's words. */
  readonly refusal = signal<string | undefined>(undefined);
  readonly sending = signal(false);
  /** A line after a send or a call that changed what the task does. */
  readonly status = signal<string | undefined>(undefined);

  /** The Stop of the reply is asked for and not yet answered. */
  readonly stopping = signal(false);
  /** The message a stop ended the reply to: its reply is over, and Stop is a send button again. */
  readonly stoppedAt = signal<string | undefined>(undefined);
  /** Whether a reply runs now in a bot's chat. */
  readonly running = computed((): boolean => {
    const now = this.view();
    return now !== undefined && now.kind === "bot" && replyRuns(now, this.stoppedAt());
  });

  /** When a turn that runs in a chat with no task began, on the app's clock: the moment it was first seen to run. */
  readonly turnStartedAt = computed((previous: number | null | undefined): number | null => {
    const now = this.view();
    return now === undefined ? null : turnStartIn(this.chat, now, this.stoppedAt(), previous, Date.now());
  });

  private readonly stop = new AbortController();
  private readonly events: PerFrame<StreamEvent<ChatEvent>>;

  constructor(
    readonly client: OperadClient,
    readonly chat: string,
    private readonly options: ChatSessionOptions = {},
  ) {
    this.events = perFrame<StreamEvent<ChatEvent>>(
      (arrived) => this.change((now) => arrived.reduce(applyEvent, now)),
      options.schedule ?? nextFrame,
    );
    this.load();
  }

  /** The page was left: nothing that ends after this is shown. */
  dispose(): void {
    this.stop.abort();
    this.events.stop();
  }

  get aborted(): boolean {
    return this.stop.signal.aborted;
  }

  change(next: (now: ChatView) => ChatView): void {
    this.view.update((now) => (now === undefined ? now : next(now)));
    this.noteOwnTask();
  }

  /** The chat's own task, as the chat has it now, is one the chips can show. */
  private noteOwnTask(): void {
    const task = untracked(this.view)?.task;
    if (task !== undefined) noteTasks([task]);
  }

  /** Reads the chat, then follows its stream from the read's last event id. A read that ends after the page was left writes only into a session nobody shows, and its stream is stopped by the same signal. */
  load(): void {
    this.failure.set(undefined);
    const stop = this.stop.signal;
    void this.client.readChat(this.chat, stop).then(
      (read) => {
        this.view.set(chatView(read));
        this.noteOwnTask();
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
            if (event.data.type === "question-end") this.options.onQuestionEnd?.(event.data.question);
            if (event.data.type === "task") this.loadDetail(event.data.task.id);
            else if (read.task !== undefined && mayHaveReported(event.data)) this.loadDetail(read.task.id);
          },
          onState: (state) => this.live.set(state),
        });
      },
      (error: unknown) => {
        this.failure.set(messageOf(error));
      },
    );
  }

  /** Reads the task's detail and the tasks that wait for it; an answer that differs only in what the page does not show changes nothing. */
  loadDetail(taskId: string): void {
    const stop = this.stop.signal;
    if (this.detail().state === "failed") this.detail.set({ state: "loading" });
    void this.client.readTask(taskId, stop).then(
      (read) => {
        const shown = this.detail();
        if (shown.state === "loaded" && JSON.stringify(shownOfDetail(shown.value)) === JSON.stringify(shownOfDetail(read))) return;
        this.detail.set({ state: "loaded", value: read });
      },
      (error: unknown) => {
        this.detail.set({ state: "failed", message: messageOf(error) });
      },
    );
    void this.client.listTasks({ state: ["queued"] }, stop).then(
      (list) => {
        const waiting = waitingForTask(taskId, list?.tasks ?? []);
        if (JSON.stringify(this.dependents()) !== JSON.stringify(waiting)) this.dependents.set(waiting);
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
    this.sending.set(true);
    this.refusal.set(undefined);
    const before = this.view();
    const wasPending = before?.task?.state === "pending";
    const agent = before?.agent ?? WORDS.agent;
    const putBack = takeForSend(draft);
    try {
      const receipt = await this.client.sendMessage(this.chat, { text }, this.stop.signal);
      if (this.aborted) return { kind: "dropped" };
      if (receipt.chat !== this.chat) return { kind: "moved", receipt };
      const sent = receipt.message;
      if (sent !== undefined) this.change((now) => withSent(now, sent));
      if (wasPending) this.status.set(WORDS.sentWorkingAgain(agent));
      return { kind: "sent" };
    } catch (error) {
      putBack();
      if (this.aborted) return { kind: "dropped" };
      this.refusal.set(chatRefusalLine(error));
      return { kind: "refused" };
    } finally {
      this.sending.set(false);
    }
  }

  /** Sends a bot's message: the text and the files kept of this chat's field, as `send` does, whether the page is left or not. */
  async sendBot(composing: boolean): Promise<Sent> {
    const held = heldOf(this.chat);
    const out = outgoing(held.text(), composing, held.chips());
    if (out === undefined || this.sending()) return { kind: "dropped" };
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
      this.refusal.set(chatRefusalLine(error));
      return { kind: "refused" };
    } finally {
      this.sending.set(false);
    }
  }

  /** /reflect: asks the server to start reflecting on the bot's recent chats; a refusal is shown under the field. */
  async reflect(): Promise<void> {
    const now = this.view();
    if (now === undefined || now.kind !== "bot") return;
    this.refusal.set(undefined);
    try {
      await this.client.startReview(now.owner, this.stop.signal);
    } catch (error) {
      if (!this.aborted) this.refusal.set(messageOf(error));
    }
  }

  /** Stops the reply that runs: one ask at a time, and once it is answered the reply is over. */
  async stopReply(): Promise<void> {
    if (this.stopping()) return;
    this.stopping.set(true);
    this.refusal.set(undefined);
    try {
      await this.client.stopChat(this.chat, this.stop.signal);
      const last = untracked(this.view)?.messages.at(-1);
      if (last !== undefined) this.stoppedAt.set(last.id);
    } catch (error) {
      if (!this.aborted) this.refusal.set(messageOf(error));
    } finally {
      this.stopping.set(false);
    }
  }

  /** A choice of the agent, model, effort or access holds for this chat only; the page then shows what the server says it runs with. */
  async choose(list: MenuList, value: string | null): Promise<void> {
    this.refusal.set(undefined);
    try {
      const settings = await this.client.changeChatSettings(this.chat, changeOf(list, value), this.stop.signal);
      if (!this.aborted) this.change((now) => withSettings(now, settings));
    } catch (error) {
      if (!this.aborted) this.refusal.set(chatRefusalLine(error));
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
      if (!this.aborted) this.refusal.set(chatRefusalLine(error));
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
      if (!this.aborted) this.refusal.set(messageOf(error));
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
      if (!this.aborted) this.refusal.set(chatRefusalLine(error));
      return false;
    }
  }

  /** Answers an open question and shows the answer in place; throws the server's refusal. */
  async answer(question: string, given: Parameters<typeof answerFor>[1], item?: Question): Promise<boolean> {
    const open = this.view()?.questions.find((seen) => seen.id === question);
    if (open === undefined) return false;
    // The answer is made for the question as the person sees it now: the card's item, when it has one.
    const answer: { readonly body: Answer; readonly shown: string } = answerFor(item ?? open, given);
    await this.client.answerQuestion(this.chat, question, answer.body, this.stop.signal);
    if (this.aborted) return false;
    this.change((now) => rememberAnswer(now, question, answer.shown));
    const task = this.view()?.task;
    if (task !== undefined) this.status.set(WORDS.sentGoesOn(this.view()?.agent ?? WORDS.agent));
    return true;
  }
}
