// The chat of an opened page, free of any view: the chat as read, then live
// from its stream (desktop/src/logic/chatstate.ts, as it is), the task's
// detail, and what the person sends and answers. Every read that ends after
// the page was left is dropped.
import { signal } from "nsh";
import type { Answer, ChatEvent, MessageReceipt, OperadClient, Question, StreamEvent, TaskDetail, TaskSummary } from "../../desktop/src/api/operad-api";
import { draftToSend, withSent } from "../../desktop/src/logic/chatpage";
import { applyEvent, chatView, followChat, rememberAnswer, type ChatView, type FollowState } from "../../desktop/src/logic/chatstate";
import { perFrame, type PerFrame, type Schedule } from "../../desktop/src/logic/frames";
import { messageOf } from "../../desktop/src/logic/host";
import { answerFor, waitingForTask } from "../../desktop/src/logic/tasks";
import { WORDS } from "../../desktop/src/logic/words";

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
  const { check, review, links, chain, mayAccept, brief, instructions, instructionMessages, createdAt } = detail;
  return { check, review, links, chain, mayAccept, brief, instructions, instructionMessages, createdAt };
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
  }

  /** Reads the chat, then follows its stream from the read's last event id. A read that ends after the page was left writes only into a session nobody shows, and its stream is stopped by the same signal. */
  load(): void {
    this.failure.set(undefined);
    const stop = this.stop.signal;
    void this.client.readChat(this.chat, stop).then(
      (read) => {
        this.view.set(chatView(read));
        if (read.task !== undefined) this.loadDetail(read.task.id);
        void followChat({
          client: this.client,
          chat: this.chat,
          from: read.lastEventId,
          signal: stop,
          onEvent: (event) => {
            this.events.push(event);
            if (event.data.type === "question-end") this.options.onQuestionEnd?.(event.data.question);
            if (event.data.type === "task") this.loadDetail(event.data.task.id);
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

  /** Sends the person's message. */
  async send(draft: string, composing: boolean): Promise<Sent> {
    const text = draftToSend(draft, composing);
    if (text === undefined || this.sending()) return { kind: "dropped" };
    this.sending.set(true);
    this.refusal.set(undefined);
    const before = this.view();
    const wasPending = before?.task?.state === "pending";
    const agent = before?.agent ?? WORDS.agent;
    try {
      const receipt = await this.client.sendMessage(this.chat, { text }, this.stop.signal);
      if (this.aborted) return { kind: "dropped" };
      if (receipt.chat !== this.chat) return { kind: "moved", receipt };
      const sent = receipt.message;
      if (sent !== undefined) this.change((now) => withSent(now, sent));
      if (wasPending) this.status.set(WORDS.sentWorkingAgain(agent));
      return { kind: "sent" };
    } catch (error) {
      if (this.aborted) return { kind: "dropped" };
      this.refusal.set(messageOf(error));
      return { kind: "refused" };
    } finally {
      this.sending.set(false);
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
