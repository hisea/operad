import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  OperadApiError,
  type Answer,
  type Done,
  type OperadClient,
  type Question,
  type TaskSummary,
} from "../api/operad-api";
import { messageOf } from "../shared/host";
import { STATE_WORDS, STEP_WORDS, WORDS } from "../shared/words";

/** The pages of the app. The agents' usage is in the menu bar (`src/bun/tray.ts`). */
export type Route =
  | { readonly page: "inbox" }
  | { readonly page: "projects" }
  | { readonly page: "bots" }
  | { readonly page: "tasks"; readonly project?: string; readonly bot?: string }
  | { readonly page: "chat"; readonly chat: string }
  | { readonly page: "terminal" }
  | { readonly page: "server" };

/** What every page gets: the generated client and the way to another page. */
export interface PageProps {
  readonly client: OperadClient;
  readonly go: (route: Route) => void;
}

export type Loaded<T> =
  | { readonly state: "loading" }
  | { readonly state: "loaded"; readonly value: T }
  | { readonly state: "failed"; readonly message: string };

/** Reads once per `key`, and again on `reload`. */
export function useLoad<T>(read: (signal: AbortSignal) => Promise<T>, key: string): {
  readonly loaded: Loaded<T>;
  readonly reload: () => void;
  readonly set: (value: T) => void;
} {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: "loading" });
  const [round, setRound] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    read(stop.signal).then(
      (value) => {
        if (!stop.signal.aborted) setLoaded({ state: "loaded", value });
      },
      (error: unknown) => {
        if (!stop.signal.aborted) setLoaded({ state: "failed", message: messageOf(error) });
      },
    );
    return () => stop.abort();
    // `read` is new on each render; `key` and `round` say when to read again.
  }, [key, round]);
  const reload = useCallback(() => setRound((value) => value + 1), []);
  const set = useCallback((value: T) => setLoaded({ state: "loaded", value }), []);
  return { loaded, reload, set };
}

export function LoadedView<T>(props: { readonly loaded: Loaded<T>; readonly children: (value: T) => ReactNode }): ReactNode {
  if (props.loaded.state === "loading") return <p className="muted">…</p>;
  if (props.loaded.state === "failed") return <p className="refusal" role="alert">{props.loaded.message}</p>;
  return props.children(props.loaded.value);
}

export function PageHead(props: { readonly title: string; readonly children?: ReactNode }): ReactNode {
  return (
    <header className="page-head">
      <h1>{props.title}</h1>
      {props.children}
    </header>
  );
}

export function StateBadge(props: { readonly task: TaskSummary }): ReactNode {
  return <span className={`badge state-${props.task.state}`}>{STATE_WORDS[props.task.state]}</span>;
}

/** The reason beside a queued or pending task, the step beside a working one (ADR 0002 D3). */
export function taskNote(task: TaskSummary): string | undefined {
  if (task.state === "working") return task.step === undefined ? undefined : STEP_WORDS[task.step];
  if (task.state === "queued" || task.state === "pending") return task.reason;
  return undefined;
}

export function TaskLine(props: { readonly task: TaskSummary; readonly onOpen?: () => void }): ReactNode {
  const note = taskNote(props.task);
  const title = props.task.title ?? props.task.id;
  return (
    <div className="task-line">
      <StateBadge task={props.task} />
      {props.onOpen === undefined ? (
        <span className="task-title">{title}</span>
      ) : (
        <button type="button" className="link task-title" onClick={props.onOpen}>
          {title}
        </button>
      )}
      {note === undefined ? null : <span className="task-note">{note}</span>}
    </div>
  );
}

/** The confirmation a refusal of Done asks for, from the server's line; undefined when none helps. */
export function confirmationFor(message: string, sent: Done): Done | undefined {
  // The server's lines (src/tasks/tasks.ts, src/projects/review.ts) quote the
  // task's id; it is left out, so an id cannot change the choice. A server
  // error code would replace this matching (a later task).
  const line = message.replace(/"[^"]*"/g, '""');
  if (line.includes("has major or critical findings; reply to the task to fix them, or a person can confirm to accept past them")) {
    return sent.pastReviewFindings === true ? undefined : { ...sent, pastReviewFindings: true };
  }
  if (line.includes("has not passed its checks on the latest work; a person can confirm to merge it without them")) {
    return sent.pastFailedChecks === true ? undefined : { ...sent, pastFailedChecks: true };
  }
  return undefined;
}

/**
 * A task's four actions (ADR 0002 D2), each where its state allows it. A
 * refused Done that a person may confirm (failed checks, a review's major
 * findings) shows the server's line and asks once more.
 */
export function TaskActions(props: {
  readonly task: TaskSummary;
  readonly client: OperadClient;
  readonly onChange: (task: TaskSummary) => void;
}): ReactNode {
  const { task, client, onChange } = props;
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const [confirm, setConfirm] = useState<Done | undefined>(undefined);

  const act = async (call: () => Promise<TaskSummary>, sent?: Done): Promise<void> => {
    setBusy(true);
    setRefusal(undefined);
    setConfirm(undefined);
    try {
      onChange(await call());
    } catch (error) {
      const message = messageOf(error);
      setRefusal(message);
      if (sent !== undefined && error instanceof OperadApiError) setConfirm(confirmationFor(message, sent));
    } finally {
      setBusy(false);
    }
  };
  const done = (body: Done): void => void act(() => client.doneTask(task.id, body), body);

  const buttons: ReactNode[] = [];
  if (task.state === "pending") {
    buttons.push(
      <button key="done" type="button" disabled={busy} onClick={() => done({})}>
        {WORDS.done}
      </button>,
      <button key="checks" type="button" disabled={busy} onClick={() => void act(() => client.runChecksAgain(task.id))}>
        {WORDS.runChecksAgain}
      </button>,
    );
  }
  if (task.state === "queued") {
    buttons.push(
      <button key="front" type="button" disabled={busy} onClick={() => void act(() => client.moveTaskToFront(task.id))}>
        {WORDS.moveToFront}
      </button>,
    );
  }
  if (task.state !== "done" && task.state !== "closed") {
    buttons.push(
      <button key="close" type="button" className="quiet" disabled={busy} onClick={() => void act(() => client.closeTask(task.id))}>
        {WORDS.close}
      </button>,
    );
  }
  if (buttons.length === 0 && refusal === undefined) return null;
  return (
    <div className="task-actions">
      <div className="buttons">{buttons}</div>
      {refusal === undefined ? null : (
        <p className="refusal" role="alert">
          {refusal}
          {confirm === undefined ? null : (
            <button type="button" className="danger" disabled={busy} onClick={() => done(confirm)}>
              {WORDS.confirmDone}
            </button>
          )}
        </p>
      )}
    </div>
  );
}

/** The answer body for a question, and the line that shows it once given. */
export function answerFor(
  question: Question,
  given: { readonly allow?: boolean; readonly choice?: string; readonly choices?: readonly string[]; readonly text?: string },
): { readonly body: Answer; readonly shown: string } {
  if (given.allow !== undefined) return { body: { allow: given.allow }, shown: given.allow ? WORDS.yes : WORDS.no };
  const text = given.text?.trim() ?? "";
  const withText = text === "" ? {} : { text };
  if (question.multiple === true) {
    const choices = given.choices ?? [];
    return { body: { choices, ...withText }, shown: [...choices, ...(text === "" ? [] : [text])].join(", ") };
  }
  if (given.choice !== undefined) return { body: { choice: given.choice, ...withText }, shown: given.choice };
  return { body: withText, shown: text };
}

/**
 * A question an agent asks, answerable in place: one row per choice, boxes
 * for several, a text field when it takes text, Yes and No otherwise.
 */
export function QuestionCard(props: {
  readonly chat: string;
  readonly question: Question;
  readonly client: OperadClient;
  readonly onAnswered: (shown: string) => void;
}): ReactNode {
  const { chat, question, client, onAnswered } = props;
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const choices = question.choices ?? [];

  const send = async (given: Parameters<typeof answerFor>[1]): Promise<void> => {
    const { body, shown } = answerFor(question, given);
    setBusy(true);
    setRefusal(undefined);
    try {
      await client.answerQuestion(chat, question.id, body);
      onAnswered(shown);
    } catch (error) {
      setRefusal(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  const yesNo = choices.length === 0 && question.freeText !== true;
  return (
    <section className="question" aria-label={question.text}>
      <p className="question-text">{question.text}</p>
      {yesNo ? (
        <div className="buttons">
          <button type="button" disabled={busy} onClick={() => void send({ allow: true })}>
            {WORDS.yes}
          </button>
          <button type="button" disabled={busy} onClick={() => void send({ allow: false })}>
            {WORDS.no}
          </button>
        </div>
      ) : null}
      {choices.length > 0 && question.multiple !== true ? (
        <div className="choices">
          {choices.map((choice) => (
            <button key={choice.label} type="button" className="choice" disabled={busy} onClick={() => void send({ choice: choice.label, text })}>
              <span>{choice.label}</span>
              {choice.description === undefined ? null : <small>{choice.description}</small>}
            </button>
          ))}
        </div>
      ) : null}
      {choices.length > 0 && question.multiple === true ? (
        <div className="choices">
          {choices.map((choice) => (
            <label key={choice.label} className="choice">
              <input
                type="checkbox"
                checked={picked.includes(choice.label)}
                onChange={(event) => {
                  const on = event.currentTarget.checked;
                  setPicked((now) => (on ? [...now, choice.label] : now.filter((label) => label !== choice.label)));
                }}
              />
              <span>{choice.label}</span>
              {choice.description === undefined ? null : <small>{choice.description}</small>}
            </label>
          ))}
        </div>
      ) : null}
      {question.freeText === true ? (
        <textarea aria-label={WORDS.answer} value={text} onChange={(event) => setText(event.currentTarget.value)} rows={2} />
      ) : null}
      {question.multiple === true || (question.freeText === true && choices.length === 0) ? (
        <div className="buttons">
          <button type="button" disabled={busy} onClick={() => void send({ choices: picked, text })}>
            {WORDS.answer}
          </button>
        </div>
      ) : null}
      {refusal === undefined ? null : (
        <p className="refusal" role="alert">
          {refusal}
        </p>
      )}
    </section>
  );
}
