/**
 * The live stream of one chat as server-sent events (`chatEvents` in
 * `api.json`): its messages, the questions its agent asks and their ends, its
 * task's state and step, and the agent's reply as it comes. Every stored event
 * carries the store's sequence number as its id, so a client that reconnects
 * with `Last-Event-ID` gets exactly what it missed. The reply's output and
 * its steps are not stored until the reply ends; each connect sends them again
 * from the start of the reply.
 *
 * A stream holds at most `streamLimitBytes` its client has not read: before
 * each event the unread backlog is looked at, and a stream further behind is
 * closed; its client resumes with `Last-Event-ID`. One event may be larger
 * than the limit, so a client that reads is never closed for it, and the
 * agent's output goes out in pieces below the limit. A comment line every
 * `heartbeatMs` of the injected clock keeps a quiet stream written to, so a
 * dead socket stops draining, falls behind and is closed too.
 */

import { CHAT_OBJECT_TYPE } from "../chats/index.ts";
import { chatEventOfFact } from "../chats/persistence.ts";
import { systemClock } from "../platform/index.ts";
import { messageOf } from "../platform/support.ts";
import { TASK_OBJECT_TYPE } from "../tasks/persistence.ts";
import { chatOwner, messageJson, questionJson, taskSummary, HttpRefusal, type ResourcesOptions } from "./resources.ts";
import {
  CLIENT_TOKEN_OBJECT_TYPE,
  CLIENT_TOKEN_RENAMED_CAUSE,
  CLIENT_TOKEN_REVOKED_CAUSE,
} from "./tokens.ts";

/** How much a client may leave unread before its stream is closed. */
export const STREAM_LIMIT_BYTES = 1024 * 1024;

/** How often a stream is written to when nothing happens. */
export const HEARTBEAT_MS = 15_000;

const HEARTBEAT = ": ping\n\n";

export interface OpenStream {
  close(): void;
}

export interface ChatStreamInput {
  readonly chat: string;
  readonly lastEventId: string | null;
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

export function chatEventStream(options: ResourcesOptions, input: ChatStreamInput): Response {
  const { chat } = input;
  const owner = chatOwner(options, chat);
  const after = afterOf(input.lastEventId);
  const encoder = new TextEncoder();
  let stopWatch: (() => void) | undefined;
  let stopOutput: (() => void) | undefined;
  let stopItems: (() => void) | undefined;
  let forget: (() => void) | undefined;
  let open = true;
  let lastTask = "";
  let beat: unknown;
  const clock = options.clock ?? systemClock;
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
  const limit = options.streamLimitBytes ?? STREAM_LIMIT_BYTES;
  interface Outbound {
    readonly data: Uint8Array;
    readonly output: boolean;
  }
  const pending: Outbound[] = [];
  let pendingBytes = 0;
  let pendingNonOutputBytes = 0;
  let totalEnqueuedBytes = 0;
  let inFlight: { readonly bytes: number; readonly output: boolean } | undefined;
  let readOutput = false;

  const queuedBytes = (controller: ReadableStreamDefaultController<Uint8Array>): number =>
    Math.max(0, -(controller.desiredSize ?? 0));
  const noteRead = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
    if (queuedBytes(controller) > 0 || inFlight === undefined) return;
    if (inFlight.output) readOutput = true;
    inFlight = undefined;
  };
  const pump = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
    if (!open) return;
    noteRead(controller);
    const item = pending.shift();
    if (item === undefined) return;
    pendingBytes -= item.data.byteLength;
    if (!item.output) pendingNonOutputBytes -= item.data.byteLength;
    totalEnqueuedBytes += item.data.byteLength;
    inFlight = { bytes: item.data.byteLength, output: item.output };
    controller.enqueue(item.data);
  };

  const end = (): void => {
    if (!open) return;
    open = false;
    if (beat !== undefined) clock.clearTimeout(beat);
    stopWatch?.();
    stopOutput?.();
    stopItems?.();
    forget?.();
  };

  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const close = (): void => {
          if (!open) return;
          end();
          for (const item of pending.splice(0)) controller.enqueue(item.data);
          pendingBytes = 0;
          pendingNonOutputBytes = 0;
          inFlight = undefined;
          controller.close();
        };
        /**
         * Queues one event's lines. Non-output events check the unread backlog
         * first; while output is in flight a reader that has read some output
         * is not closed for it. Pieces go out as the reader pulls.
         */
        const write = (texts: readonly string[], output: boolean): void => {
          if (!open) return;
          noteRead(controller);
          if (!output) {
            const unread = queuedBytes(controller) + pendingBytes;
            if (unread > limit) {
              const hasOutput =
                pending.some((item) => item.output) || inFlight?.output === true;
              const nonOutputUnread =
                pendingNonOutputBytes +
                (inFlight !== undefined && !inFlight.output ? queuedBytes(controller) : 0);
              if (!hasOutput || !readOutput || nonOutputUnread > limit) {
                close();
                return;
              }
            }
          }
          for (const text of texts) {
            const data = encoder.encode(text);
            pending.push({ data, output });
            pendingBytes += data.byteLength;
            if (!output) pendingNonOutputBytes += data.byteLength;
          }
          if (queuedBytes(controller) === 0) pump(controller);
        };
        const frame = (event: Record<string, unknown>, id?: number): string => {
          const head = id === undefined ? "" : `id: ${id}\n`;
          return `${head}event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`;
        };
        const send = (event: Record<string, unknown>, id?: number): void => {
          const head = id === undefined ? "" : `id: ${id}\n`;
          write([`${head}event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`], false);
        };
        // A character is at most 4 bytes in UTF-8 and up to 6 in JSON: a piece stays below the limit.
        const piece = Math.max(1, Math.floor(limit / 8));
        const heartbeat = (): void => {
          beat = undefined;
          write([HEARTBEAT], false);
          if (open) beat = clock.setTimeout(heartbeat, heartbeatMs);
        };
        forget = input.track({ close });
        write([": open\n\n"], false);
        beat = clock.setTimeout(heartbeat, heartbeatMs);
        const stopWatchNow = options.store.watch(
          (fact) => {
            // The rest of a replay after a close is not sent.
            if (!open) return;
            try {
              const object = fact.object;
              if (object === undefined) return;
              if (object.type === CLIENT_TOKEN_OBJECT_TYPE) {
                if (
                  (fact.cause === CLIENT_TOKEN_REVOKED_CAUSE || fact.cause === CLIENT_TOKEN_RENAMED_CAUSE) &&
                  !input.authorised()
                ) {
                  close();
                }
                return;
              }
              if (object.type === CHAT_OBJECT_TYPE && object.id === chat) {
                const event = chatEventOfFact(fact);
                if (event?.type === "message") send({ type: "message", message: messageJson(event.message) }, fact.seq);
                else if (event?.type === "question") {
                  send({ type: "question", question: questionJson(event.question) }, fact.seq);
                } else if (event?.type === "question-end") {
                  send({ type: "question-end", question: event.questionId, reason: event.reason }, fact.seq);
                }
                return;
              }
              const found = owner.task;
              if (object.type === TASK_OBJECT_TYPE && found !== undefined && object.id === found.task.id) {
                const task = found.tasks.get(found.task.id);
                if (task === undefined) return;
                const summary = taskSummary(found.tasks, task);
                // Only a change a person sees is sent, not every stored change.
                const key = JSON.stringify({ ...summary, updatedAt: 0 });
                if (key === lastTask) return;
                lastTask = key;
                send({ type: "task", task: summary }, fact.seq);
              }
            } catch (error) {
              options.log(`the events of chat ${chat} failed: ${messageOf(error)}`);
              close();
            }
          },
          {
            after,
            onError: (error) => {
              options.log(`the events of chat ${chat} stopped: ${messageOf(error)}`);
              close();
            },
          },
        );
        if (open) stopWatch = stopWatchNow;
        else stopWatchNow();
        const stopOutputNow = options.chats.watchOutput(chat, (output) => {
          const frames: string[] = [];
          for (let at = 0; at < output.text.length || at === 0; at += piece) {
            frames.push(frame({ type: "output", from: output.from + at, text: output.text.slice(at, at + piece) }));
          }
          write(frames, true);
        });
        // A close during the replay inside the call ran before the stop was known.
        if (open) stopOutput = stopOutputNow;
        else stopOutputNow();
        const stopItemsNow = options.chats.watchItems(chat, (item) => {
          // Steps of the running reply are paced like its output, never closed for their backlog.
          write([frame({ type: "item", index: item.index, at: item.at, item: item.item })], true);
        });
        if (open) stopItems = stopItemsNow;
        else stopItemsNow();
      },
      pull(controller) {
        if (queuedBytes(controller) === 0) pump(controller);
      },
      cancel() {
        pending.length = 0;
        pendingBytes = 0;
        pendingNonOutputBytes = 0;
        inFlight = undefined;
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
