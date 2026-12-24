/**
 * The live stream of one chat as server-sent events (`chatEvents` in
 * `api.json`): its messages, the questions its agent asks and their ends, its
 * task's state and step, and the agent's reply as it comes. Every stored event
 * carries the store's sequence number as its id, so a client that reconnects
 * with `Last-Event-ID` gets exactly what it missed. The reply's output and
 * its steps are not stored until the reply ends; each connect sends them again
 * from the start of the reply.
 *
 * A reader may fall behind; how far it may depends on whether it is still
 * reading, not on whether it once did. A stream with more than
 * `streamLimitBytes` unread stays open while its reader takes pieces, and is
 * closed when the reader took nothing for `STALL_BEATS` heartbeats of the
 * injected clock. Whatever the progress, a stream whose unread queue would
 * pass `streamHardLimitBytes` is closed too. Everything queued goes out in
 * slices of at most `SLICE_BYTES`, so a large event shows progress while it
 * is read. A comment line every `heartbeatMs` keeps a quiet stream written
 * to, so a dead socket stops draining, falls behind and is closed. The client
 * of a closed stream resumes with `Last-Event-ID`.
 *
 * A close drops the queue at once. Two kinds of close still send what is
 * queued, as fast as the reader takes it and only while it keeps taking: the
 * server's own failure (a failed watch or event), and the hard limit reached
 * by the replay of a connect, whose reader has only just arrived and must get
 * a part to resume further on.
 *
 * The change stream (`changeEvents`) is the second stream on the same
 * machinery: it says that something a person sees in a list changed (a task,
 * a question, a bot, a login) and carries no content, so a client reads the
 * list again. It starts at the present unless the client sends
 * `Last-Event-ID`.
 */

import { readOnce } from "../agents/index.ts";
import { CHAT_OBJECT_TYPE, MESSAGE_FACT, type ChatMessage } from "../chats/index.ts";
import { botOfChat } from "../bots/index.ts";
import { chatEventOfFact } from "../chats/persistence.ts";
import { systemClock } from "../platform/index.ts";
import { messageOf } from "../platform/support.ts";
import { TASK_OBJECT_TYPE } from "../tasks/persistence.ts";
import type { Fact, WatchOptions } from "../store/index.ts";
import { OBJECT_PUT_FACT, OBJECT_REMOVE_FACT } from "../store/sqlite.ts";
import type { Task, Tasks } from "../tasks/types.ts";
import { checkQueueEntries, watchCheckQueue } from "../projects/check-queue.ts";
import { NODE_KEY_OBJECT_TYPE } from "./node-keys.ts";
import { NODE_ID, NODE_TYPE, nodeDataOf } from "./tailnet/status.ts";
import { workerNodeJson, workerNodesOf } from "./worker-nodes.ts";
import { tailnetLoginItem } from "./tailnet/inbox.ts";
import { BOT_OBJECT_TYPE } from "../bots/bots.ts";
import { SERVED_PROJECTS_OBJECT_TYPE } from "../projects/home-projects.ts";
import {
  allTasks,
  chatOwner,
  botJson,
  findTask,
  messageJson,
  messageZone,
  questionJson,
  scheduleZone,
  taskSummary,
  HttpRefusal,
  type ResourcesOptions,
} from "./resources.ts";
import {
  CLIENT_TOKEN_OBJECT_TYPE,
  CLIENT_TOKEN_RENAMED_CAUSE,
  CLIENT_TOKEN_REVOKED_CAUSE,
} from "./tokens.ts";

/** How much a client may leave unread without having to keep taking it. */
export const STREAM_LIMIT_BYTES = 1024 * 1024;

/**
 * The most one stream queues. A connect may queue the running reply (500 steps,
 * each thinking step at most 4000 characters of up to 6 bytes in JSON: 12 MB),
 * its text, and a stored message as large as a client takes (16 MiB); 64 MiB
 * holds all three.
 */
export const STREAM_HARD_LIMIT_BYTES = 64 * 1024 * 1024;

/** Heartbeats without a piece taken after which a reader above the limit is given up. */
export const STALL_BEATS = 2;

/** The most bytes handed to the reader at once. */
const SLICE_BYTES = 64 * 1024;

/** How often a stream is written to when nothing happens. */
export const HEARTBEAT_MS = 15_000;

const HEARTBEAT = ": ping\n\n";

export interface OpenStream {
  close(): void;
}

export interface ChatStreamInput {
  readonly chat: string;
  readonly lastEventId: string | null;
  /** The client asked for the events of waiting messages; one that did not never gets them. */
  readonly waiting?: boolean | undefined;
  /** True while the client's token still works. */
  readonly authorised: () => boolean;
  /** Called with the stream once it is open, and its forget when it ends. */
  readonly track: (stream: OpenStream) => () => void;
}

function afterOf(lastEventId: string | null): number {
  if (lastEventId === null || lastEventId.trim().length === 0) return 0;
  if (!/^\d+$/.test(lastEventId.trim())) throw new HttpRefusal(400, "Last-Event-ID must be an event id of this stream");
  return Number(lastEventId.trim());
}

/** What a stream's body gets to work with once it is open. */
interface StreamHandle {
  /** Queues one event with an optional id. */
  readonly send: (event: Record<string, unknown>, id?: number) => void;
  /** Queues frames. */
  readonly write: (texts: readonly string[]) => void;
  /** One event's frame, without an id. */
  readonly frame: (event: Record<string, unknown>) => string;
  /** Ends the stream and drops what is queued. */
  readonly close: () => void;
  /** Bytes of one piece of output. */
  readonly piece: number;
  /** Registers what ends with the stream; it runs at once if the stream already ended. */
  readonly own: (stop: () => void) => void;
  /**
   * Watches the store's facts of `objects` after `after`, without the data of
   * a stored object, which no event holds; a throw in `onFact` or a failed
   * watch is logged as `label` and closes the stream once what is queued is
   * sent. Facts replayed after a close are not passed on.
   */
  readonly watchFacts: (
    label: string,
    after: number,
    objects: NonNullable<WatchOptions["objects"]>,
    onFact: (fact: Fact) => void,
  ) => void;
}

/**
 * The machinery both streams share: the queue and its limits for a reader that
 * does not read, the heartbeat, tracking so a revoked token closes the stream,
 * and the body. `setup` connects the stream to what it follows.
 */
function serveStream(
  options: ResourcesOptions,
  track: (stream: OpenStream) => () => void,
  setup: (stream: StreamHandle) => void,
): Response {
  const encoder = new TextEncoder();
  const stops: (() => void)[] = [];
  let forget: (() => void) | undefined;
  // `open` until the body is closed; `watching` while events are still queued.
  let open = true;
  let watching = true;
  // True while the stream is set up, when the replay is queued before the reader can take any.
  let connecting = true;
  let beat: unknown;
  const clock = options.clock ?? systemClock;
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
  const limit = options.streamLimitBytes ?? STREAM_LIMIT_BYTES;
  const hardLimit = options.streamHardLimitBytes ?? STREAM_HARD_LIMIT_BYTES;
  const pending: Uint8Array[] = [];
  let pendingBytes = 0;
  /** A slice was handed over and is not yet known to be taken. */
  let inFlight = false;
  /** The reader took a slice since the last heartbeat. */
  let took = false;
  let quietBeats = 0;

  const queuedBytes = (controller: ReadableStreamDefaultController<Uint8Array>): number =>
    Math.max(0, -(controller.desiredSize ?? 0));
  const noteRead = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
    if (!inFlight || queuedBytes(controller) > 0) return;
    inFlight = false;
    took = true;
  };
  const stopWatching = (): void => {
    if (!watching) return;
    watching = false;
    for (const stop of stops.splice(0)) stop();
  };
  const end = (): void => {
    if (!open) return;
    open = false;
    pending.length = 0;
    pendingBytes = 0;
    if (beat !== undefined) clock.clearTimeout(beat);
    stopWatching();
    forget?.();
  };
  const close = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
    if (!open) return;
    end();
    controller.close();
  };
  const pump = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
    if (!open) return;
    noteRead(controller);
    const head = pending[0];
    if (head === undefined) return;
    const slice = head.subarray(0, SLICE_BYTES);
    if (slice.byteLength === head.byteLength) pending.shift();
    else pending[0] = head.subarray(slice.byteLength);
    pendingBytes -= slice.byteLength;
    inFlight = true;
    controller.enqueue(slice);
    if (!watching && pending.length === 0) close(controller);
  };
  /** Takes no more events, and closes once what is queued is sent. */
  const finish = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
    stopWatching();
    if (pending.length === 0) close(controller);
  };

  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        /** Queues one event's lines, unless the queue would pass the hard limit. Slices go out as the reader pulls. */
        const write = (texts: readonly string[]): void => {
          if (!watching) return;
          noteRead(controller);
          const frames = texts.map((text) => encoder.encode(text));
          const bytes = frames.reduce((sum, data) => sum + data.byteLength, 0);
          if (queuedBytes(controller) + pendingBytes + bytes > hardLimit) {
            if (connecting) finish(controller);
            else close(controller);
            return;
          }
          for (const data of frames) pending.push(data);
          pendingBytes += bytes;
          if (queuedBytes(controller) === 0) pump(controller);
        };
        const frame = (event: Record<string, unknown>, id?: number): string => {
          const head = id === undefined ? "" : `id: ${id}\n`;
          return `${head}event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`;
        };
        const heartbeat = (): void => {
          beat = undefined;
          noteRead(controller);
          const unread = queuedBytes(controller) + pendingBytes;
          quietBeats = took ? 0 : quietBeats + 1;
          took = false;
          if (quietBeats >= STALL_BEATS && (!watching || unread > limit)) {
            close(controller);
            return;
          }
          write([HEARTBEAT]);
          if (open) beat = clock.setTimeout(heartbeat, heartbeatMs);
        };
        const own = (stop: () => void): void => {
          // A close during a replay inside the call ran before the stop was known.
          if (watching) stops.push(stop);
          else stop();
        };
        forget = track({ close: () => close(controller) });
        write([": open\n\n"]);
        beat = clock.setTimeout(heartbeat, heartbeatMs);
        setup({
          send: (event, id) => write([frame(event, id)]),
          write,
          frame: (event) => frame(event),
          close: () => close(controller),
          // A character is at most 4 bytes in UTF-8 and up to 6 in JSON: a piece stays below the limit.
          piece: Math.max(1, Math.floor(limit / 8)),
          own,
          watchFacts: (label, after, objects, onFact) => {
            own(
              options.store.watch(
                (fact) => {
                  // The rest of a replay after a close is not sent.
                  if (!watching) return;
                  try {
                    onFact(fact);
                  } catch (error) {
                    options.log(`the events of ${label} failed: ${messageOf(error)}`);
                    finish(controller);
                  }
                },
                {
                  after,
                  objects,
                  objectData: false,
                  onError: (error) => {
                    options.log(`the events of ${label} stopped: ${messageOf(error)}`);
                    finish(controller);
                  },
                },
              ),
            );
          },
        });
        connecting = false;
      },
      pull(controller) {
        if (queuedBytes(controller) === 0) pump(controller);
      },
      cancel() {
        end();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: 0 }),
  );
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
    },
  });
}

/** True for a token fact that ends the client's access while its token no longer works. */
function endsToken(fact: Fact, authorised: () => boolean): boolean {
  return (fact.cause === CLIENT_TOKEN_REVOKED_CAUSE || fact.cause === CLIENT_TOKEN_RENAMED_CAUSE) && !authorised();
}

/** What a task's list row shows: its summary without the time of the last change, and its place in the queue. */
function seenOf(tasks: Tasks, task: Task, bots: ResourcesOptions["bots"], models?: ResourcesOptions["models"]): string {
  return JSON.stringify({
    ...taskSummary(tasks, task, bots, models),
    updatedAt: 0,
    front: task.queueFront ?? 0,
    reason: task.reason ?? null,
    stepAt: task.stepAt ?? null,
  });
}

export function chatEventStream(options: ResourcesOptions, input: ChatStreamInput): Response {
  const { chat } = input;
  const owner = chatOwner(options, chat);
  const zone = (message: Omit<ChatMessage, "seq">): string | undefined =>
    messageZone(
      options,
      message,
      owner.task === undefined ? undefined : scheduleZone(owner.task.tasks.get(owner.task.task.id) ?? owner.task.task),
    );
  const after = afterOf(input.lastEventId);
  return serveStream(options, input.track, (stream) => {
    let lastTask = "";
    const followed = [
      { type: CLIENT_TOKEN_OBJECT_TYPE },
      { type: CHAT_OBJECT_TYPE, id: chat },
      ...(owner.task === undefined ? [] : [{ type: TASK_OBJECT_TYPE, id: owner.task.task.id }]),
    ];
    stream.watchFacts(`chat ${chat}`, after, followed, (fact) => {
      const object = fact.object;
      if (object === undefined) return;
      if (object.type === CLIENT_TOKEN_OBJECT_TYPE) {
        if (endsToken(fact, input.authorised)) stream.close();
        return;
      }
      if (object.type === CHAT_OBJECT_TYPE && object.id === chat) {
        const event = chatEventOfFact(fact);
        if (event?.type === "message") stream.send({ type: "message", message: messageJson(event.message, zone(event.message)) }, fact.seq);
        else if (event?.type === "question") {
          stream.send({ type: "question", question: questionJson(event.question) }, fact.seq);
        } else if (event?.type === "question-end") {
          stream.send({ type: "question-end", question: event.questionId, reason: event.reason }, fact.seq);
        } else if (input.waiting === true && event?.type === "waiting") {
          stream.send({ type: "waiting", message: messageJson(event.message, zone(event.message)) }, fact.seq);
        } else if (input.waiting === true && event?.type === "waiting-edit") {
          stream.send({ type: "waiting-edit", message: event.messageId, text: event.text }, fact.seq);
        } else if (input.waiting === true && event?.type === "waiting-end") {
          stream.send({ type: "waiting-end", message: event.messageId, reason: event.reason }, fact.seq);
        }
        return;
      }
      const found = owner.task;
      if (object.type === TASK_OBJECT_TYPE && found !== undefined && object.id === found.task.id) {
        const task = found.tasks.get(found.task.id);
        if (task === undefined) return;
        // Only a change a person sees is sent, not every stored change.
        const key = seenOf(found.tasks, task, options.bots, options.models);
        if (key === lastTask) return;
        lastTask = key;
        stream.send({ type: "task", task: taskSummary(found.tasks, task, options.bots, options.models) }, fact.seq);
      }
    });
    stream.own(
      options.chats.watchOutput(chat, (output) => {
        const frames: string[] = [];
        for (let at = 0; at < output.text.length || at === 0; at += stream.piece) {
          frames.push(stream.frame({ type: "output", from: output.from + at, text: output.text.slice(at, at + stream.piece) }));
        }
        stream.write(frames);
      }),
    );
    stream.own(
      options.chats.watchItems(chat, (item) => {
        stream.write([stream.frame({ type: "item", index: item.index, at: item.at, item: item.item })]);
      }),
    );
  });
}

/** What the tailnet node shows a person: its login link, state, name and address, not when it was read. */
function tailnetShown(options: ResourcesOptions): string {
  const stored = options.store.get(NODE_TYPE, NODE_ID);
  if (stored === undefined) return "";
  const data = nodeDataOf(stored.data);
  return JSON.stringify({
    login: tailnetLoginItem(options.store)?.url ?? "",
    state: data.state,
    enabled: data.enabled,
    hostname: data.hostname,
    name: data.selfName,
    address: data.selfAddress,
    url: data.url,
    note: data.note,
  });
}

/** What changes a bot's page: a topic made, renamed, closed or opened again, or a message in one or in the bot's own chat. */
const TOPIC_CAUSES: ReadonlySet<string> = new Set(["chats:open", "chats:title", "chats:close", "chats:open-again"]);

/** The bot whose page a chat's fact changes, or undefined. Of the bot's own chat only its messages show there. */
function topicChange(fact: Fact, chatId: string): string | undefined {
  const bot = botOfChat(chatId);
  if (bot === undefined) return undefined;
  if (fact.kind === MESSAGE_FACT) return bot;
  if (chatId === `bot-${bot}`) return undefined;
  return fact.kind === OBJECT_PUT_FACT && typeof fact.cause === "string" && TOPIC_CAUSES.has(fact.cause) ? bot : undefined;
}

export interface ChangeStreamInput {
  readonly lastEventId: string | null;
  readonly authorised: () => boolean;
  readonly track: (stream: OpenStream) => () => void;
}

// The settings agents page holds this stream while it is visible: the agents' statuses are asked again while it is
// open. It sends an agents change once when it opens, for a check that ended before it, and one when a state
// changed. It holds nothing once the client closes it or its token is revoked.
export function agentWatchStream(options: ResourcesOptions, input: ChangeStreamInput): Response {
  return serveStream(options, input.track, (stream) => {
    const stopHold = options.agentStatus?.hold();
    const stopWatch = options.agentStatus?.watch(() => stream.send({ type: "agents" }, options.store.lastSeq()));
    stream.own(() => {
      stopHold?.();
      stopWatch?.();
    });
    stream.send({ type: "agents" }, options.store.lastSeq());
    stream.watchFacts("agents", options.store.lastSeq(), [{ type: CLIENT_TOKEN_OBJECT_TYPE }], (fact) => {
      if (endsToken(fact, input.authorised)) stream.close();
    });
  });
}

/**
 * The stream of changes in what the lists show (`changeEvents`). An event names
 * what changed and carries no content: a task by its id and owner, a chat whose
 * question opened or ended, a bot, the tailnet login or the node's state, the list of served projects, a reading of a
 * plan that ended. Only a change a person
 * sees is sent: a task is sent when its summary changed, not on every stored
 * change. Without `Last-Event-ID` it starts at the present.
 */
export function changeEventStream(options: ResourcesOptions, input: ChangeStreamInput): Response {
  const resumed = input.lastEventId !== null && input.lastEventId.trim().length > 0;
  const after = resumed ? afterOf(input.lastEventId) : options.store.lastSeq();
  return serveStream(options, input.track, (stream) => {
    // What each task showed when the stream began: a stored change that shows the same is not sent.
    // After a resume the gap may hold changes, so each task is sent once at its first fact.
    const seen = new Map<string, string>();
    const owners = new Map<string, Task["owner"]>();
    const atStart = readOnce(options.models);
    for (const { task, tasks } of allTasks(options)) {
      owners.set(task.id, task.owner);
      if (!resumed) seen.set(task.id, seenOf(tasks, task, options.bots, atStart));
    }
    // A login already waiting is not a change; after a resume it may have come during the gap.
    // What the bot list answers show of each bot when the stream began; a stored change that shows the same is not
    // sent. After a resume each bot is sent once at its first fact. It is what the list's answer holds, so a field
    // added there is followed without being named here.
    const botShown = (id: string): string | undefined => {
      const bot = options.bots?.find(id);
      return bot === undefined ? undefined : JSON.stringify(botJson(bot, options.models));
    };
    const seenBots = new Map<string, string | undefined>();
    if (!resumed) for (const bot of options.bots?.list() ?? []) seenBots.set(bot.id, botShown(bot.id));
    // The tailnet login link and the node's state, name and address: a login finished in a browser, or a
    // node that came up after a start, is sent as a login change so an open settings page reads it again.
    let login: string | undefined = resumed ? undefined : tailnetShown(options);
    const followed = [
      { type: CLIENT_TOKEN_OBJECT_TYPE },
      { type: TASK_OBJECT_TYPE },
      { type: CHAT_OBJECT_TYPE },
      { type: BOT_OBJECT_TYPE },
      { type: SERVED_PROJECTS_OBJECT_TYPE },
      { type: NODE_TYPE, id: NODE_ID },
      { type: NODE_KEY_OBJECT_TYPE },
    ];
    const nodesKey = (): string =>
      JSON.stringify(workerNodesOf(options.store, options.workerNodes).map(workerNodeJson));
    const checksKey = (): string =>
      JSON.stringify(
        options.projects.flatMap((project) =>
          checkQueueEntries(project.projects.projectPath).map((entry) => ({ project: project.id, ...entry })),
        ),
      );
    let lastNodes = resumed ? "" : nodesKey();
    let lastChecks = checksKey();
    const sendQueuesIfChanged = (): void => {
      const nodes = nodesKey();
      const checks = checksKey();
      if (nodes === lastNodes && checks === lastChecks) return;
      lastNodes = nodes;
      lastChecks = checks;
      stream.send({ type: "queues" });
    };
    const stopChecksWatch = watchCheckQueue(sendQueuesIfChanged);
    const stopNodesWatch = options.watchQueues?.(sendQueuesIfChanged);
    const stopUsage = options.watchUsage?.(() => stream.send({ type: "usage" }, options.store.lastSeq()));
    const stopAgentStatus = options.agentStatus?.watch(() => stream.send({ type: "agents" }, options.store.lastSeq()));
    // An agent's list of models arrived: a form or a menu that was made without it reads its choices again.
    const stopModels = options.models?.watch?.(() => stream.send({ type: "agents" }, options.store.lastSeq()));
    stream.own(() => {
      stopChecksWatch();
      stopNodesWatch?.();
      stopUsage?.();
      stopAgentStatus?.();
      stopModels?.();
    });
    stream.watchFacts("changes", after, followed, (fact) => {
      const object = fact.object;
      if (object === undefined) return;
      if (object.type === CLIENT_TOKEN_OBJECT_TYPE) {
        if (endsToken(fact, input.authorised)) stream.close();
        return;
      }
      if (object.type === TASK_OBJECT_TYPE) {
        const found = findTask(options, object.id);
        const task = found?.tasks.get(object.id);
        if (found === undefined || task === undefined) {
          // A task that was removed (ADR 0002 D7): the lists that showed it read again.
          const owner = owners.get(object.id);
          if (fact.kind !== OBJECT_REMOVE_FACT || owner === undefined) return;
          owners.delete(object.id);
          seen.delete(object.id);
          stream.send({ type: "task", task: object.id, owner: { type: owner.type, id: owner.id } }, fact.seq);
          return;
        }
        owners.set(object.id, task.owner);
        const key = seenOf(found.tasks, task, options.bots, options.models);
        if (seen.get(object.id) === key) return;
        seen.set(object.id, key);
        stream.send({ type: "task", task: task.id, owner: { type: task.owner.type, id: task.owner.id } }, fact.seq);
        return;
      }
      if (object.type === CHAT_OBJECT_TYPE) {
        const event = chatEventOfFact(fact);
        if (event?.type === "question" || event?.type === "question-end") {
          stream.send({ type: "question", chat: object.id }, fact.seq);
        }
        const bot = topicChange(fact, object.id);
        if (bot !== undefined && options.bots?.find(bot) !== undefined) stream.send({ type: "topics", bot }, fact.seq);
        return;
      }
      if (object.type === BOT_OBJECT_TYPE) {
        const shown = botShown(object.id);
        if (seenBots.has(object.id) && seenBots.get(object.id) === shown) return;
        seenBots.set(object.id, shown);
        stream.send({ type: "bot", bot: object.id }, fact.seq);
        return;
      }
      if (object.type === SERVED_PROJECTS_OBJECT_TYPE) {
        stream.send({ type: "projects" }, fact.seq);
        return;
      }
      if (object.type === NODE_TYPE && object.id === NODE_ID) {
        const now = tailnetShown(options);
        if (now === login) return;
        login = now;
        stream.send({ type: "login" }, fact.seq);
        return;
      }
      if (object.type === NODE_KEY_OBJECT_TYPE) {
        sendQueuesIfChanged();
      }
    });
  });
}
