/**
 * The turns of one pi run: the reply, the silent turn that saves the memory,
 * the compaction, and the turn that goes on when the room ran out.
 */

import { messageOf } from "../../platform/support.ts";
import { readImage } from "../worker/images.ts";
import type { WorkerCompact, WorkerCompaction } from "./protocol.ts";
import { isCancelled, type PiRun, type PiSession } from "./run.ts";
import type { Tally } from "./tally.ts";

const CONTINUE_AFTER_COMPACTION =
  "Your last answer was cut off because there was no room left. The session is smaller now. Go on from where you stopped.";

export class PiTurns {
  /** The one compaction of the run, when it had one. */
  compaction: WorkerCompaction | undefined;
  // What the reply said and the context it ended with, held back from the save
  // turn and the compaction that may follow it.
  #heldText: string | null | undefined;
  #heldContext: number | undefined;
  // Armed again for each prompt: the save turn settles after the reply did.
  #settle: () => void = () => undefined;
  #settled: Promise<void> = Promise.resolve();

  constructor(
    private readonly run: PiRun,
    private readonly session: PiSession,
    private readonly tally: Tally,
    private readonly modelWindow: number | undefined,
  ) {
    this.#arm();
  }

  /** What the reply said last; null when it said nothing. */
  get said(): string | null {
    return this.#heldText !== undefined ? this.#heldText : (this.tally.lastText ?? null);
  }

  /** The context the reply ended with, or what the compaction left of it. */
  get contextUsed(): number | undefined {
    return this.#heldContext ?? this.tally.contextUsed;
  }

  /** pi told that the turn is over. */
  settle(): void {
    this.#settle();
  }

  #arm(): void {
    this.#settled = new Promise<void>((resolve) => {
      this.#settle = resolve;
    });
  }

  /** Waits for the turn that runs, unless the run was cancelled. */
  async #untilSettled(): Promise<void> {
    if (!isCancelled(this.run)) await this.#settled;
  }

  /**
   * The reply: gives pi the prompt and waits for the turn. `started` is called
   * once pi gave it to the model. Resolves with why the prompt could not be
   * given; a cancelled run has no such reason.
   */
  async reply(started: () => void): Promise<string | undefined> {
    const { input } = this.run;
    try {
      const images = await Promise.all((input.images ?? []).map((image) => readImage(image)));
      // The prompt is operad's text, not a line at pi's terminal: a leading
      // `/` is never one of pi's commands or a prompt template.
      await this.session.prompt(input.prompt, {
        expandPromptTemplates: false,
        preflightResult: (disposition) => {
          if (disposition === "started") started();
        },
        ...(images.length === 0
          ? {}
          : { images: images.map((image) => ({ type: "image" as const, data: image.data, mimeType: image.mediaType })) }),
      });
    } catch (error) {
      if (!isCancelled(this.run)) return messageOf(error);
    }
    await this.#untilSettled();
    return undefined;
  }

  /**
   * The one silent turn in which a bot saves what it should keep, before any
   * compaction (ADR 0002 D12): its words do not show, and what the reply said,
   * how it stopped and its error stay as they were. A failed save turn is
   * logged and the compaction goes on; it never fails the reply.
   */
  async #saveTurn(flush: string | undefined): Promise<boolean> {
    if (flush === undefined) return false;
    const { run, tally } = this;
    const before = { error: tally.lastError, stop: tally.lastStop, text: tally.lastText };
    run.quiet = true;
    this.#arm();
    try {
      await this.session.prompt(flush, { expandPromptTemplates: false });
      await this.#untilSettled();
      return tally.lastError === undefined;
    } catch (error) {
      run.io.log(`the memory flush before compaction failed: ${messageOf(error)}`);
      return false;
    } finally {
      run.quiet = false;
      tally.lastError = before.error;
      tally.lastStop = before.stop;
      tally.lastText = before.text;
    }
  }

  /** Compacts the session; false when that failed, which is logged. */
  async #compact(reason: WorkerCompaction["reason"], flushed: boolean): Promise<boolean> {
    try {
      const done = await this.session.compact();
      const after = done.estimatedTokensAfter;
      this.compaction = { reason, before: done.tokensBefore, ...(after === undefined ? {} : { after }), flushed };
      if (after !== undefined) this.#heldContext = after;
      return true;
    } catch (error) {
      this.run.io.log(`the compaction failed: ${messageOf(error)}`);
      return false;
    }
  }

  /**
   * After a turn (ADR 0023 D12): when the context is over the share of the
   * window the input names, or the input asks for it, one silent turn lets the
   * agent write what it should keep, then pi compacts the session. A failed
   * flush or compaction never fails the reply.
   */
  async compactIfDue(options: WorkerCompact): Promise<void> {
    const usage = this.session.getContextUsage();
    const window = usage?.contextWindow ?? this.modelWindow ?? 0;
    const before = usage?.tokens ?? this.tally.contextUsed ?? 0;
    const forced = options.only === true || options.now === true;
    if (!forced && !(window > 0 && before >= options.at * window)) return;
    this.#heldText = options.only === true ? null : (this.tally.lastText ?? null);
    this.#heldContext = this.tally.contextUsed;
    const flushed = await this.#saveTurn(options.flush);
    if (!isCancelled(this.run)) await this.#compact(forced ? "manual" : "threshold", flushed);
  }

  /**
   * The last message stopped for lack of room (stopReason "length"): the turn
   * is not done. Once, pi compacts the session and the same turn goes on; when
   * that fails, or the turn stops for length again, the caller fails the turn.
   * A bot's chat gets its save turn first, as before any compaction; with the
   * context full it may fail, and the compaction goes on without it.
   */
  async recoverFromLength(): Promise<void> {
    const { run, tally } = this;
    const flushed = await this.#saveTurn(run.input.compact?.flush);
    if (isCancelled(run) || !(await this.#compact("threshold", flushed)) || isCancelled(run)) return;
    this.#arm();
    const usageBefore = tally.lastUsage;
    try {
      await this.session.prompt(CONTINUE_AFTER_COMPACTION, { expandPromptTemplates: false });
      await this.#untilSettled();
    } catch (error) {
      run.io.log(`the turn could not go on after the compaction: ${messageOf(error)}`);
      tally.lastStop = "length";
    }
    // The estimate stands only until the continuation has a message of its own.
    if (tally.lastUsage !== usageBefore) this.#heldContext = undefined;
  }
}
