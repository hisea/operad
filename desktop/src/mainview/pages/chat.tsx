import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Message } from "../../api/operad-api";
import { messageOf } from "../../logic/host";
import { WORDS } from "../../logic/words";
import { applyEvent, chatView, followChat, rememberAnswer, type ChatView, type FollowOptions, type FollowState } from "../../logic/chatstate";
import { PageHead, QuestionCard, TaskActions, TaskLine, type PageProps } from "../ui";

function speaker(message: Message, view: ChatView): string {
  if (message.from === "person") return WORDS.you;
  if (message.from === "agent") return view.agent ?? WORDS.agent;
  return "";
}

function title(view: ChatView): string {
  if (view.task !== undefined) return view.task.title ?? view.task.id;
  if (view.kind === "project") return `${WORDS.project} · ${view.owner}`;
  if (view.kind === "bot") return `${WORDS.bot} · ${view.owner}`;
  return `${WORDS.task} · ${view.owner}`;
}

/**
 * The one chat page of bots, projects and tasks: the messages, the agent's
 * reply as it comes, and its questions answered in place, live from the
 * chat's stream. A task's chat also has its state and actions.
 */
export function ChatPage(
  props: PageProps & { readonly chat: string; readonly wait?: FollowOptions["wait"] },
): ReactNode {
  const { client, chat } = props;
  const [view, setView] = useState<ChatView | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const [live, setLive] = useState<FollowState>("live");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const stop = new AbortController();
    setView(undefined);
    setFailure(undefined);
    client.readChat(chat, stop.signal).then(
      (read) => {
        if (stop.signal.aborted) return;
        setView(chatView(read));
        void followChat({
          client,
          chat,
          from: read.lastEventId,
          signal: stop.signal,
          onEvent: (event) => setView((now) => (now === undefined ? now : applyEvent(now, event))),
          onState: setLive,
          ...(props.wait === undefined ? {} : { wait: props.wait }),
        });
      },
      (error: unknown) => {
        if (!stop.signal.aborted) setFailure(messageOf(error));
      },
    );
    return () => stop.abort();
  }, [client, chat, props.wait]);

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
  }, [view?.messages.length, view?.output]);

  const send = async (): Promise<void> => {
    const text = draft.trim();
    if (text === "") return;
    setSending(true);
    setRefusal(undefined);
    try {
      const receipt = await client.sendMessage(chat, { text });
      setDraft("");
      if (receipt.chat !== chat) {
        // A reply to a done task opened a new task: follow it there.
        props.go({ page: "chat", chat: receipt.chat });
        return;
      }
      const sent = receipt.message;
      if (sent !== undefined) {
        setView((now) =>
          now === undefined || now.messages.some((message) => message.id === sent.id)
            ? now
            : { ...now, messages: [...now.messages, sent] },
        );
      }
    } catch (error) {
      setRefusal(messageOf(error));
    } finally {
      setSending(false);
    }
  };

  if (failure !== undefined) {
    return (
      <div className="page">
        <p className="refusal" role="alert">
          {failure}
        </p>
      </div>
    );
  }
  if (view === undefined) return <div className="page muted">…</div>;
  return (
    <div className="page chat-page">
      <PageHead title={title(view)}>
        {live === "reconnecting" ? <span className="muted">{WORDS.reconnecting}</span> : null}
      </PageHead>
      {view.task === undefined ? null : (
        <div className="chat-task">
          <TaskLine task={view.task} />
          <TaskActions task={view.task} client={client} onChange={(task) => setView((now) => (now === undefined ? now : { ...now, task }))} />
        </div>
      )}
      <div className="transcript" aria-live="polite">
        {view.messages.map((message) =>
          message.from === "note" ? (
            <p key={message.id} className="note">
              {message.text}
            </p>
          ) : (
            <article key={message.id} className={`message from-${message.from}${message.failed === true ? " failed" : ""}`}>
              <header>{speaker(message, view)}</header>
              <div className="text">{message.text}</div>
              {message.attachments.length === 0 ? null : (
                <ul className="attachments">
                  {message.attachments.map((attachment) => (
                    <li key={attachment.name}>{attachment.name}</li>
                  ))}
                </ul>
              )}
            </article>
          ),
        )}
        {view.output === "" ? null : (
          <article className="message from-agent writing" aria-label="output">
            <header>{view.agent ?? WORDS.agent}</header>
            <div className="text">{view.output}</div>
          </article>
        )}
        {view.ended.map((ended) => (
          <section key={ended.id} className="question ended" aria-label={ended.text}>
            <p className="question-text">{ended.text}</p>
            <p className="muted">
              {ended.reason === "answered" ? WORDS.answered : WORDS.noLongerOpen}
              {ended.answer === undefined ? "" : `: ${ended.answer}`}
            </p>
          </section>
        ))}
        {view.questions.map((question) => (
          <QuestionCard
            key={question.id}
            chat={chat}
            question={question}
            client={client}
            onAnswered={(shown) => setView((now) => (now === undefined ? now : rememberAnswer(now, question.id, shown)))}
          />
        ))}
        <div ref={end} />
      </div>
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          aria-label={WORDS.send}
          value={draft}
          rows={3}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <button type="submit" disabled={sending || draft.trim() === ""}>
          {WORDS.send}
        </button>
        {refusal === undefined ? null : (
          <p className="refusal" role="alert">
            {refusal}
          </p>
        )}
      </form>
    </div>
  );
}
