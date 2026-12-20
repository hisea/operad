// A stand-in for the server, for looking at the phone app by hand
// (`bun scripts/ios-stand-in.ts`, then `cd ios/app && nsh run --target ios` and
// pair with the address and token it prints). It is never the real server: it
// holds a few made-up tasks (a long chat that goes on live, a question, a
// pending task with findings, a task with steps) and answers the calls the
// task page makes. The token is a made-up word.
const TOKEN = "stand-in-token";
const PORT = Number(process.env["PORT"] ?? 8766);
const MINUTE = 60_000;
const start = Date.now();

type Json = Record<string, unknown>;

const summary = (id: string, extra: Json = {}): Json => ({
  id,
  owner: { type: "project", id: "p1" },
  state: "working",
  step: "work",
  queue: "default",
  model: "anthropic/sonnet",
  chat: `chat-${id}`,
  createdAt: start - 60 * MINUTE,
  updatedAt: start - MINUTE,
  ...extra,
});

const person = (id: string, text: string, ago: number): Json => ({ id, from: "person", text, attachments: [], time: start - ago * MINUTE });
const agent = (id: string, text: string, ago: number, extra: Json = {}): Json => ({ id, from: "agent", text, attachments: [], time: start - ago * MINUTE, ...extra });

const longTask = summary("261219-long", { title: "A long chat that goes on" });
const askTask = summary("261219-ask", { title: "Phone: pair again after a token is revoked" });
const pendTask = summary("261219-pend", { title: "Desktop on nsh: the native module", state: "pending", step: undefined, model: "anthropic/opus" });
const stepsTask = summary("261219-steps", { title: "Review of Desktop on nsh: the new design", state: "done", step: undefined, model: "pi" });
const queuedTask = summary("261219-next", { title: "Desktop on nsh: shell, pairing, pages, inbox", state: "queued", step: undefined, reason: "waiting for 261219-pend" });

const question: Json = {
  id: "q1",
  text: "When a phone's token is revoked, what should the app do with the chats it already shows?",
  askedAt: start - 2 * MINUTE,
  freeText: true,
  choices: [
    { label: "Clear them and show Pair", description: "Nothing from the server stays on the phone." },
    { label: "Keep them, read only", description: "The person can still read, but not send." },
    { label: "Keep them until the app closes", description: "They are gone at the next start." },
  ],
};

const steps = [
  { kind: "thinking", text: "The brief asks for the whole change against the design, so I need the diff first, then each page file." },
  { kind: "tool", name: "run_command", summary: "git diff --stat main...HEAD", result: "ok" },
  { kind: "tool", name: "read_file", summary: "desktop/app/pages.tsx", result: "ok" },
  { kind: "tool", name: "read_file", summary: "desktop/app/chat.tsx", result: "ok" },
  { kind: "tool", name: "read_file", summary: "desktop/app/ui.tsx", result: "ok" },
  { kind: "tool", name: "run_command", summary: "nsh test desktop/app --trace", result: "failed", error: "nsh: no display to draw on" },
  { kind: "tool", name: "run_command", summary: "security find-generic-password -s operad", result: "refused", reason: "Reading the keychain is not allowed for this task." },
  { kind: "text", text: "The task branch differs from main in desktop/ only." },
];

const longMessages: Json[] = Array.from({ length: 600 }, (_, index) =>
  index % 2 === 0
    ? person(`m${index}`, `Question ${index}: what does step ${index / 2} of the plan do?`, 700 - index)
    : agent(`m${index}`, `Step ${(index - 1) / 2} reads the files, then **changes** one of them.\n\n\`\`\`ts\nconst step = ${index};\n\`\`\`\n\nSee [the notes](https://example.test/notes/${index}).`, 700 - index, {
        tookMs: 48_000,
        tokens: 12_000,
        ...(index % 6 === 1 ? { items: steps } : {}),
      }),
);

const chats = new Map<string, Json>([
  [
    "chat-261219-long",
    { id: "chat-261219-long", kind: "task", owner: "261219-long", agent: "claude", task: longTask, messages: longMessages, questions: [], answered: [], lastEventId: "1" },
  ],
  [
    "chat-261219-ask",
    {
      id: "chat-261219-ask",
      kind: "task",
      owner: "261219-ask",
      agent: "claude",
      task: askTask,
      messages: [person("a1", "手机的 token 作废以后，要能重新配对，不用删掉应用。", 20), agent("a2", "The server now refuses a revoked token. The phone shows the refusal, but the chats it loaded before are still on the screen.", 10, { tookMs: 48_000, tokens: 12_000 })],
      questions: [question],
      answered: [],
      lastEventId: "1",
    },
  ],
  [
    "chat-261219-pend",
    {
      id: "chat-261219-pend",
      kind: "task",
      owner: "261219-pend",
      agent: "claude",
      task: pendTask,
      messages: [person("p1", "Build the native module.", 30), agent("p2", "The module is in desktop/native/. It keeps a token in the keychain and draws a mermaid block as a picture.", 12, { tookMs: 228_000, tokens: 86_000, items: steps })],
      questions: [],
      answered: [],
      lastEventId: "1",
    },
  ],
  [
    "chat-261219-steps",
    {
      id: "chat-261219-steps",
      kind: "task",
      owner: "261219-steps",
      agent: "pi",
      task: stepsTask,
      messages: [person("s1", "Review the change.", 30), agent("s2", "I'll start with the repository's state and the design files.", 12, { tookMs: 124_000, tokens: 38_000, items: [steps[0], steps[1], steps[2], steps[3], steps[5], { kind: "text", text: "I'll start with the repository's state and the design files." }] })],
      questions: [],
      answered: [],
      lastEventId: "1",
    },
  ],
]);

const detail = (task: Json, extra: Json = {}): Json => ({ ...task, after: [], checks: [], doneBy: "accept", openerMayAccept: false, instructions: [], reports: [], ...extra });
const details = new Map<string, Json>([
  ["261219-long", detail(longTask)],
  ["261219-ask", detail(askTask)],
  [
    "261219-pend",
    detail(pendTask, {
      check: { passed: true, current: true },
      review: {
        id: "261219-rev",
        state: "done",
        commit: "abc",
        findings: [
          { severity: "major", file: "desktop/native/nsh-keychain/src/lib.rs", line: 41, summary: "The token is logged on a failed read", fix: "Leave the token out of the log line." },
          { severity: "nit", file: "desktop/native/nsh-mermaid/src/lib.rs", line: 9, summary: "A name could be shorter", fix: "" },
        ],
      },
      links: [{ number: 1, kind: "check", state: "passed", startedAt: start - 20 * MINUTE, endedAt: start - 20 * MINUTE + 228_000 }],
    }),
  ],
  ["261219-steps", detail(stepsTask)],
]);

const inbox: Json = {
  items: [
    { kind: "question", chat: "chat-261219-ask", question, task: askTask },
    { kind: "task", task: { ...pendTask, reason: "Waiting for acceptance, checks passed" } },
    { kind: "task", task: { ...longTask } },
    { kind: "task", task: { ...stepsTask, state: "pending", reason: "Waiting for acceptance" } },
  ],
};

const json = (body: unknown, status = 200): Response => Response.json(body, { status });
const refuse = (message: string, status = 409): Response => json({ message }, status);

const encoder = new TextEncoder();
let eventId = 1;

/** A server-sent stream that stays open: `send` writes one event; a comment keeps it alive. */
function stream(onOpen: (send: (data: unknown, id?: number) => void) => (() => void) | void, request: Request): Response {
  let close: (() => void) | void;
  let keep: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (data: unknown, id?: number): void => {
        try {
          controller.enqueue(encoder.encode(`${id === undefined ? "" : `id: ${id}\n`}data: ${JSON.stringify(data)}\n\n`));
        } catch {
          // The phone left.
        }
      };
      controller.enqueue(encoder.encode(": open\n\n"));
      keep = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": keep\n\n"));
        } catch {
          // The phone left.
        }
      }, 15_000);
      close = onOpen(send);
    },
    cancel() {
      if (keep !== undefined) clearInterval(keep);
      if (typeof close === "function") close();
    },
  });
  request.signal.addEventListener("abort", () => {
    if (keep !== undefined) clearInterval(keep);
    if (typeof close === "function") close();
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}

/** What goes on in the long chat: a reply is written, with a step, then it becomes a message. */
function goOnInLongChat(send: (data: unknown, id?: number) => void): () => void {
  let count = 600;
  const timer = setInterval(() => {
    const text = `Live reply ${count}: reading the files, then changing one of them.`;
    send({ type: "item", index: 0, at: 0, item: { kind: "tool", name: "read_file", summary: "desktop/app/chat.tsx", result: "running" } });
    let at = 0;
    const words = text.split(" ");
    const typing = setInterval(() => {
      const next = words.slice(at, at + 2).join(" ");
      if (next === "") {
        clearInterval(typing);
        eventId += 1;
        send({ type: "message", message: agent(`m${count}`, text, 0, { tookMs: 9_000, tokens: 1_200 }) }, eventId);
        count += 1;
        return;
      }
      send({ type: "output", from: at === 0 ? 0 : words.slice(0, at).join(" ").length + 1, text: `${at === 0 ? "" : " "}${next}` });
      at += 2;
    }, 700);
  }, 12_000);
  return () => clearInterval(timer);
}

const server = Bun.serve({
  port: PORT,
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get("authorization") !== `Bearer ${TOKEN}`) return refuse("the token is not known", 401);
    const path = url.pathname;
    const method = request.method;
    if (method === "GET") {
      if (path === "/v1/inbox") return json(inbox);
      if (path === "/v1/projects") return json({ projects: [{ id: "p1", name: "operad-next", chat: "chat-p1", queues: ["default"], defaultQueue: "default", doneBy: "person" }] });
      if (path === "/v1/bots") return json({ bots: [] });
      if (path === "/v1/events") return stream(() => undefined, request);
      if (path === "/v1/tasks") {
        const states = url.searchParams.getAll("state");
        return json({ tasks: states.includes("queued") ? [queuedTask] : [] });
      }
      const taskMatch = /^\/v1\/tasks\/([^/]+)$/.exec(path);
      if (taskMatch !== null) {
        const found = details.get(taskMatch[1] ?? "");
        return found === undefined ? refuse("no such task", 404) : json(found);
      }
      const eventsMatch = /^\/v1\/chats\/([^/]+)\/events$/.exec(path);
      if (eventsMatch !== null) {
        return stream((send) => (eventsMatch[1] === "chat-261219-long" ? goOnInLongChat(send) : undefined), request);
      }
      const chatMatch = /^\/v1\/chats\/([^/]+)$/.exec(path);
      if (chatMatch !== null) {
        const found = chats.get(chatMatch[1] ?? "");
        return found === undefined ? refuse("no such chat", 404) : json(found);
      }
    }
    if (method === "POST") {
      const body = (await request.json().catch(() => ({}))) as Json;
      if (/^\/v1\/chats\/[^/]+\/messages$/.test(path)) {
        const chat = path.split("/")[3] ?? "";
        if (typeof body["text"] === "string" && body["text"].includes("refuse")) return refuse("The task is closed.");
        return json({ chat, delivered: true, message: { id: `sent-${Date.now()}`, from: "person", text: body["text"], attachments: [], time: Date.now() } });
      }
      if (/^\/v1\/chats\/[^/]+\/questions\/[^/]+\/answer$/.test(path)) return json({ chat: path.split("/")[3] ?? "", question: path.split("/")[5] ?? "" });
      if (path === "/v1/tasks/261219-pend/done") {
        if (body["pastReviewFindings"] !== true) {
          return refuse('task "261219-pend" has major or critical findings; reply to the task to fix them, or a person can confirm to accept past them');
        }
        return json({ ...pendTask, state: "working", step: "merge" });
      }
      if (path.endsWith("/run-checks-again")) return json({ ...pendTask, state: "working", step: "check" });
      if (path.endsWith("/close")) return json({ ...pendTask, state: "closed" });
    }
    return refuse("no such call", 404);
  },
});

console.log(`stand-in server at http://127.0.0.1:${server.port}, token ${TOKEN}`);
