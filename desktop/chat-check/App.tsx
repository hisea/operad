// The app's chat page (../app/chat.tsx) alone, for `nsh test`, on a fake of
// the generated client: each request is a call to the embedding app the test
// plays (`host.call("call", { name, args })`), which answers with the value or
// the server's refusal; each chat stream is fed by the test's `event`s, and
// its `leave` takes the page away.
import { host, mount, signal } from "nsh";
import { Window } from "nsh/desktop";
import { OperadApiError, type OperadClient } from "../src/api/operad-api";
import { builds, ChatPage, pictures, selectedTexts } from "../app/chat";
import { showTheme, themeShown } from "../app/raised";
import { builtInThemes } from "../src/logic/builtin-themes";
import { diagramStyle } from "../src/logic/diagramtheme";
import { loadThemes } from "../src/logic/theme";
import { exportMermaidSvg } from "nsh-mermaid/tsx";
import { changes } from "../app/changes";
import { forgetTasks, noteTasks } from "../app/taskbook";
import { started } from "../app/motion";
import { chipBuilds } from "../app/taskchip";
import type { TaskSummary } from "../src/api/operad-api";

host.on("ask-builds", () => host.post("builds", { ...builds, ...chipBuilds }));
// The movements the page started, by name (app/motion.ts), for the tests to count.
host.on("ask-motion", () => host.post("motion", [...started]));

// What the app holds of tasks besides the chat's own: the test plays the lists the app has read.
host.on("known", (payload) => {
  if (Array.isArray(payload)) noteTasks(payload as unknown as readonly TaskSummary[]);
});
host.on("forget", () => forgetTasks());
// The app's change stream says an agent's list of models arrived.
host.on("models", () => changes.emit({ events: [{ type: "agents" }], reconnected: false }));

// The pictures drawn, the theme the app shows, and the package's own SVG of a source drawn as the page draws it.
host.on("ask-pictures", () => host.post("pictures", pictures));
host.on("theme", (id) => {
  const theme = loadThemes(builtInThemes(), new Map()).themes.get(String(id));
  if (theme !== undefined) showTheme(theme);
});
host.on("ask-svg", (code) => {
  const { colors, customCss, fills } = diagramStyle(themeShown());
  void exportMermaidSvg(String(code), { theme: "base", colors, customCss }).then((svg) => host.post("svg", { svg, colors, fills }));
});

host.on("ask-selection", () => {
  void selectedTexts().then((texts) => host.post("selected", texts));
});

/** What the test answers a request with; with a `delay`, the page has it that many milliseconds of its clock later. */
type Answer = ({ readonly value: unknown } | { readonly refusal: { readonly status: number; readonly message: string; readonly field?: string } }) & { readonly delay?: number };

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

/** What the test is told of an argument: a file's bytes are told as their size, type and first byte, the abort signal not at all. */
async function told(arg: unknown): Promise<unknown> {
  if (arg instanceof Blob) {
    const bytes = new Uint8Array(await arg.arrayBuffer());
    return { blob: { size: bytes.length, type: arg.type, first: bytes.length === 0 ? -1 : (bytes[0] ?? -1) } };
  }
  return arg;
}

async function request(name: string, args: readonly unknown[]): Promise<unknown> {
  const sent = await Promise.all(args.filter((arg) => !(arg instanceof AbortSignal)).map(told));
  const answer = (await host.call("call", { name, args: sent })) as Answer;
  if (answer.delay !== undefined) await new Promise((resolve) => setTimeout(resolve, answer.delay));
  if ("refusal" in answer) throw new OperadApiError(answer.refusal.status, answer.refusal.message, answer.refusal.field);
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

/** A file of a message: the test answers with its bytes as numbers. */
async function messageFile(...args: readonly unknown[]): Promise<Response> {
  const answer = (await request("readMessageFile", args)) as { readonly bytes?: readonly number[]; readonly breaks?: boolean };
  // A body that fails when it is read, after the answer came.
  if (answer.breaks === true) {
    return new Response(
      new ReadableStream({
        pull: (controller) => {
          controller.error(new Error("the body broke"));
        },
      }),
    );
  }
  return new Response(new Uint8Array(answer.bytes ?? []));
}

const client = new Proxy(
  {},
  {
    get: (_target, name) =>
      name === "chatEvents" ? chatEvents : name === "readMessageFile" ? messageFile : (...args: readonly unknown[]) => request(String(name), args),
  },
) as OperadClient;

// The test's `leave` event leaves the page, as going to another page does.
const shown = signal(true);
host.on("leave", () => shown.set(false));
host.on("return", () => shown.set(true));

mount(() => (
  <Window id="main">
    {() =>
      shown() ? (
        <ChatPage client={client} chat="chat-task-aaaa" go={(route) => host.post("go", route)} onRefusal={(message) => host.post("refusal", message)} />
      ) : null
    }
  </Window>
));
