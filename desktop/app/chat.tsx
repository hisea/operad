// The one chat page of bots, projects and tasks (ADR 0002 D10): the chat as
// read, then live from its stream (src/logic/chatstate.ts). Messages are
// Markdown in nsh's TextView, the agent's reply grows in place, and mermaid
// code blocks are drawn by the desktop's own module. The list is inverted: it
// rests at the bottom and keeps its place while a reply grows. A task's chat
// also has the task's state and actions.
import { cleanup, Image, List, signal, Text, View } from "nsh";
import { Input, TextView } from "nsh/base";
import type { TextViewCodeBlock } from "nsh/base";
import { Mermaid } from "nsh-mermaid";
import type { Message, OperadClient } from "../src/api/operad-api";
import { chatRows, chatTitle, draftToSend, isDiagram, replyStats, speakerOf, svgSource, withSent, type ChatRow } from "../src/logic/chatpage";
import { applyEvent, chatView, followChat, rememberAnswer, type ChatView, type FollowState } from "../src/logic/chatstate";
import { messageOf } from "../src/logic/host";
import { taskNote } from "../src/logic/tasks";
import { STATE_WORDS, WORDS } from "../src/logic/words";
import { Button, Muted, QuestionCard, Refusal, TaskActions, Title, type Route } from "./pages";

export interface ChatPageProps {
  readonly client: OperadClient;
  readonly chat: string;
  readonly go: (route: Route) => void;
}

/** A code block as TextView draws it, highlighted by its language. */
function Code(props: { readonly block: TextViewCodeBlock }) {
  return <TextView document={{ blocks: [{ type: "codeBlock", ...props.block }] }} />;
}

/** A mermaid block drawn as a picture; its code while it is drawn, or when it cannot be. */
function Diagram(props: { readonly block: TextViewCodeBlock }) {
  const picture = signal<string | undefined>(undefined);
  void Mermaid.render(props.block.code).then(
    (svg) => picture.set(svgSource(svg)),
    () => picture.set(undefined),
  );
  return (
    <View>
      {() => {
        const src = picture();
        return src === undefined ? <Code block={props.block} /> : <Image testID="diagram" src={src} class="w-full" style={{ aspectRatio: 1.6 }} />;
      }}
    </View>
  );
}

/** Markdown as the chat shows it: links are not live, and mermaid blocks are drawn once the message is whole. */
function Markdown(props: { readonly text: string; readonly streaming?: boolean }) {
  return (
    <TextView
      markdown={props.text}
      options={{ streaming: props.streaming === true }}
      links="report"
      selectable
      contextMenu={[{ id: "copy" }]}
      renderCodeBlock={(block) => (props.streaming !== true && isDiagram(block) ? <Diagram block={block} /> : <Code block={block} />)}
    />
  );
}

// The line under an agent's reply, its time and tokens at the right end; nothing when neither is known.
function ReplyLine(props: { readonly message: Message }) {
  const stats = replyStats(props.message);
  if (stats === undefined) return null;
  return (
    <View testID={`stat:${props.message.id}`} class="flex-row justify-end">
      <Text class="text-xs text-muted-foreground">{stats}</Text>
    </View>
  );
}

function MessageRow(props: { readonly message: Message; readonly view: ChatView }) {
  const { message } = props;
  if (message.from === "note") return <Muted text={message.text} />;
  return (
    <View testID={`message:${message.id}`} class={message.from === "person" ? "gap-1 rounded-md bg-muted p-2" : "gap-1 p-2"}>
      <Text class="text-xs font-medium text-muted-foreground">{speakerOf(message, props.view)}</Text>
      {message.from === "person" ? <Text class="text-sm text-foreground">{message.text}</Text> : <Markdown text={message.text} />}
      {message.attachments.map((attachment) => (
        <Text class="text-xs text-muted-foreground">{attachment.name}</Text>
      ))}
      <ReplyLine message={message} />
    </View>
  );
}

/**
 * The chat page. It reads the chat, then follows its stream from the read's
 * last event id; the stream reconnects with the last id it saw.
 */
export function ChatPage(props: ChatPageProps) {
  const { client, chat } = props;
  const view = signal<ChatView | undefined>(undefined);
  const failure = signal<string | undefined>(undefined);
  const live = signal<FollowState>("live");
  const draft = signal("");
  const composing = signal(false);
  const sending = signal(false);
  const refusal = signal<string | undefined>(undefined);
  const stop = new AbortController();
  cleanup(() => stop.abort());
  const change = (next: (now: ChatView) => ChatView): void => view.update((now) => (now === undefined ? now : next(now)));

  void client.readChat(chat, stop.signal).then(
    (read) => {
      if (stop.signal.aborted) return;
      view.set(chatView(read));
      void followChat({
        client,
        chat,
        from: read.lastEventId,
        signal: stop.signal,
        onEvent: (event) => change((now) => applyEvent(now, event)),
        onState: (state) => live.set(state),
      });
    },
    (error: unknown) => {
      if (!stop.signal.aborted) failure.set(messageOf(error));
    },
  );

  const send = async (): Promise<void> => {
    const text = draftToSend(draft(), composing());
    if (text === undefined || sending()) return;
    sending.set(true);
    refusal.set(undefined);
    try {
      const receipt = await client.sendMessage(chat, { text });
      // The page was left while the reply was sent: nothing here is shown any more.
      if (stop.signal.aborted) return;
      draft.set("");
      if (receipt.chat !== chat) {
        // A reply to a done task opened a new task: follow it there.
        props.go({ page: "chat", chat: receipt.chat });
        return;
      }
      const sent = receipt.message;
      if (sent !== undefined) change((now) => withSent(now, sent));
    } catch (error) {
      if (!stop.signal.aborted) refusal.set(messageOf(error));
    } finally {
      sending.set(false);
    }
  };

  const row = (item: ChatRow, now: ChatView) => {
    if (item.kind === "message") return <MessageRow message={item.message} view={now} />;
    if (item.kind === "output") {
      return (
        <View testID="output" class="gap-1 p-2">
          <Text class="text-xs font-medium text-muted-foreground">{now.agent ?? WORDS.agent}</Text>
          <Markdown text={item.text} streaming />
        </View>
      );
    }
    if (item.kind === "ended") {
      const { ended } = item;
      const state = ended.reason === "answered" ? WORDS.answered : WORDS.noLongerOpen;
      return (
        <View testID={`ended:${ended.id}`} class="gap-1 rounded-md border border-border p-2">
          <Text class="text-sm text-foreground">{ended.text}</Text>
          <Muted text={ended.answer === undefined ? state : `${state}: ${ended.answer}`} />
        </View>
      );
    }
    const { question } = item;
    return (
      <View class="rounded-md border border-border p-2">
        <QuestionCard chat={chat} question={question} client={client} onAnswered={(shown) => change((current) => rememberAnswer(current, question.id, shown))} />
      </View>
    );
  };

  return (
    <View class="flex-1 gap-2 p-4">
      {() => {
        const line = failure();
        if (line !== undefined) return <Refusal text={line} />;
        const now = view();
        if (now === undefined) return <Muted text="…" />;
        const task = now.task;
        const note = task === undefined ? undefined : taskNote(task);
        return (
          <View class="gap-2">
            <View class="flex-row items-center gap-2">
              <Title text={chatTitle(now)} />
              {live() === "reconnecting" ? <Muted text={WORDS.reconnecting} /> : null}
            </View>
            {task === undefined ? null : (
              <View testID="task" class="gap-1">
                <View class="flex-row items-center gap-2">
                  <Text class="text-sm font-medium text-foreground">{STATE_WORDS[task.state]}</Text>
                  {note === undefined ? null : <Muted text={note} />}
                </View>
                <TaskActions task={task} client={client} onChange={(changed) => change((current) => ({ ...current, task: changed }))} />
              </View>
            )}
          </View>
        );
      }}
      <List
        testID="messages"
        class="flex-1"
        contentClass="gap-2"
        inverted
        each={(() => {
          const now = view();
          return now === undefined ? [] : chatRows(now);
        })()}
        keyExtractor={(item) => item.key}
      >
        {(item) => (
          <View>
            {() => {
              const now = view();
              return now === undefined ? null : row(item(), now);
            }}
          </View>
        )}
      </List>
      <View class="gap-1">
        <View class="flex-row items-end gap-2">
          <Input
            testID="draft"
            multiline
            submitBehavior="submit"
            accessibilityLabel={WORDS.send}
            value={draft()}
            onChange={({ value }) => draft.set(value)}
            onCompositionChange={({ composing: now }) => composing.set(now)}
            onSubmit={() => void send()}
            class="flex-1 rounded-md border border-border px-2 py-1 text-sm text-foreground"
          />
          <Button label={WORDS.send} testID="send" onPress={() => void send()} />
        </View>
        {() => {
          const line = refusal();
          return line === undefined ? null : <Refusal text={line} />;
        }}
      </View>
    </View>
  );
}
