// The app's chat page (../app/chat.tsx) alone, for `nsh test`, on a fake of
// the generated client: each request is a call to the embedding app the test
// plays (`host.call("call", { name, args })`), which answers with the value or
// the server's refusal; each chat stream is fed by the test's `event`s, and
// its `leave` takes the page away.
import { cleanup, host, mount, signal } from "nsh";
import { Window } from "nsh/desktop";
import { OperadApiError, type OperadClient } from "../src/api/operad-api";
import { builds, ChatPage, selectedTexts } from "../app/chat";
import { forgetTasks, noteTasks } from "../app/taskbook";
import { chipBuilds } from "../app/taskchip";
import type { TaskSummary } from "../src/api/operad-api";

host.on("ask-builds", () => host.post("builds", { ...builds, ...chipBuilds }));

// What the app holds of tasks besides the chat's own: the test plays the lists the app has read.
host.on("known", (payload) => {
  if (Array.isArray(payload)) noteTasks(payload as unknown as readonly TaskSummary[]);
});
host.on("forget", () => forgetTasks());

host.on("ask-selection", () => {
  void selectedTexts().then((texts) => host.post("selected", texts));
});

/** What the test answers a request with. */
type Answer = { readonly value: unknown } | { readonly refusal: { readonly status: number; readonly message: string } };

/** A piece of a chat stream the test sends: its text, or its end. */
interface Piece {
  readonly connect: number;
  readonly text?: string;
  readonly end?: boolean;
}

const streams = new Map<number, ReadableStreamDefaultController<Uint8Array>>();
let connects = 0;

function pieceOf(payload: unknown): Piece {
  const fields = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
  return {
    connect: typeof fields["connect"] === "number" ? fields["connect"] : 0,
    ...(typeof fields["text"] === "string" ? { text: fields["text"] } : {}),
    end: fields["end"] === true,
  };
}

host.on("event", (payload) => {
  const piece = pieceOf(payload);
  const stream = streams.get(piece.connect);
  if (stream === undefined) return;
  if (piece.text !== undefined) stream.enqueue(new TextEncoder().encode(piece.text));
  if (piece.end === true) {
    streams.delete(piece.connect);
    stream.close();
  }
});

async function request(name: string, args: readonly unknown[]): Promise<unknown> {
  const answer = (await host.call("call", { name, args: args.filter((arg) => !(arg instanceof AbortSignal)) })) as Answer;
  if ("refusal" in answer) throw new OperadApiError(answer.refusal.status, answer.refusal.message);
  return answer.value;
}

async function chatEvents(...args: readonly unknown[]): Promise<Response> {
  await request("chatEvents", args);
  connects += 1;
  const connect = connects;
  const signal = args.find((arg): arg is AbortSignal => arg instanceof AbortSignal);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      streams.set(connect, controller);
      signal?.addEventListener("abort", () => streams.delete(connect), { once: true });
    },
  });
  return new Response(body);
}

const client = new Proxy(
  {},
  {
    get: (_target, name) =>
      name === "chatEvents" ? chatEvents : (...args: readonly unknown[]) => request(String(name), args),
  },
) as OperadClient;

// The test's `leave` event leaves the page, as going to another page does.
const shown = signal(true);
host.on("leave", () => shown.set(false));

function Shown() {
  cleanup(() => {
    void Promise.resolve().then(() => host.post("left", null));
  });
  return (
    <ChatPage
      client={client}
      chat="chat-task-aaaa"
      go={(route) => host.post("go", route)}
      onRefusal={(message) => host.post("refusal", message)}
    />
  );
}

mount(() => (
  <Window id="main">
    {() => (shown() ? <Shown /> : null)}
  </Window>
));
