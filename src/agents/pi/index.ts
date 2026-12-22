/**
 * The pi adapter: runs sessions with the pi coding agent library the person
 * installed (or the copy in the home), enforcing the access profile in its
 * tool_call hook.
 */

import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type {
  AgentAdapter,
  AgentMcpServer,
  AgentNode,
  AgentResumeRequest,
  AgentSession,
  AgentStartRequest,
} from "../adapter.ts";
import type { AccessProfile } from "../access/index.ts";
import { messageOf } from "../../platform/support.ts";
import { mcpServersOf } from "../runtime/mcp.ts";
import { createLocalSession, createRefusedSession } from "../worker/local.ts";
import { workerEnvironmentEntries } from "../worker/environment.ts";
import {
  createWorkerProcessSession,
  type WorkerProcessProgram,
} from "../worker/process-session.ts";
import { accessForNode, createNodeSession } from "../worker/node-session.ts";
import { runWorker, type WorkerHooks } from "./worker.ts";
import type { WorkerIo } from "./worker.ts";
import type { ImageInput } from "../worker/images.ts";
import type {
  WorkerCompact,
  WorkerInput,
  WorkerPrune,
  WorkerThinkingLevel,
} from "./protocol.ts";
import { THINKING_LEVELS } from "./protocol.ts";
import type { PiLibrary } from "./pi-install.ts";

export { THINKING_LEVELS, DEFAULT_BASH_TIMEOUT_SECS } from "./protocol.ts";
export type {
  WorkerCompact,
  WorkerInput,
  WorkerLine,
  WorkerPrune,
  WorkerThinkingLevel,
} from "./protocol.ts";
export {
  DEFAULT_PI_COMMAND,
  PI_FLOOR,
  PI_PACKAGE,
  PI_VERSION,
  PiInstallError,
  PiTooOldError,
  compareVersions,
  entryOf,
  findHomePi,
  findPi,
  homePiPackageDir,
  loadPi,
  piPresent,
  signInCommandFor,
  unfoundCommand,
} from "./pi-install.ts";
export type { PiInstall, PiLibrary } from "./pi-install.ts";
export { authFileHasCredential, authFileProviders } from "./auth-file.ts";
export * from "./prune.ts";

export const DEFAULT_AUTH_PATH = "~/.pi/agent/auth.json";
export const DEFAULT_MODELS_PATH = "~/.pi/agent/models.json";

/** Expands a leading `~` to the user's home directory. */
function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return isAbsolute(path) ? path : join(process.cwd(), path);
}

/** What an adapter may configure for every pi session it starts. */
export interface PiAdapterOptions {
  /** The operad home whose plugin folder may hold an installed pi. */
  readonly home: string;
  /** The pi command: a name on PATH or a path; unset means `pi`. */
  readonly piCommand?: string | undefined;
  readonly model?: string | undefined;
  readonly preferProvider?: string | undefined;
  readonly offeredModels?: readonly string[] | undefined;
  readonly thinkingLevel?: WorkerThinkingLevel | undefined;
  readonly authPath?: string | undefined;
  readonly modelsPath?: string | undefined;
  readonly agentDir?: string | undefined;
  readonly sessionDir?: string | undefined;
  readonly bashTimeoutSecs?: number | undefined;
  readonly useOwnSettings?: boolean | undefined;
  readonly retry?: boolean | undefined;
  readonly compact?: WorkerCompact | undefined;
  readonly prune?: WorkerPrune | undefined;
  readonly skills?: readonly string[] | undefined;
  readonly secretValues?: readonly string[] | undefined;
  readonly images?: readonly ImageInput[] | undefined;
  readonly now?: (() => number) | undefined;
  readonly pruneNow?: (() => number) | undefined;
  /** Replaces the loaded pi library; the tests use it for a fake runtime. */
  readonly pi?: PiLibrary | undefined;
  readonly registerProviders?: WorkerHooks["registerProviders"];
  readonly observeResources?: WorkerHooks["observeResources"];
  /** Tells the caller that a one-time permission was used; a false answer refuses it. */
  readonly useGrant?: ((waitId: string) => boolean | Promise<boolean>) | undefined;
  /** Extra environment variables for the agent process; server env is filtered. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** Test seam: replaces the worker child program. */
  readonly workerProgram?: WorkerProcessProgram | undefined;
}

export class PiAdapter implements AgentAdapter {
  readonly name = "pi";
  private options: PiAdapterOptions;
  private readonly usedGrants = new Set<string>();

  constructor(options: PiAdapterOptions) {
    this.options = options;
  }

  setModel(model: string | undefined): void {
    this.options = { ...this.options, model };
  }

  start(request: AgentStartRequest): Promise<AgentSession> {
    return Promise.resolve(this.open(request));
  }

  resume(request: AgentResumeRequest): Promise<AgentSession> {
    return Promise.resolve(this.open(request, request.sessionId));
  }

  private async grantUsed(waitId: string): Promise<boolean> {
    if (this.usedGrants.has(waitId)) return false;
    if (this.options.useGrant !== undefined) {
      try {
        if (!(await this.options.useGrant(waitId))) return false;
      } catch {
        return false;
      }
    }
    this.usedGrants.add(waitId);
    return true;
  }

  /**
   * A session on a worker node: the node adds its own folder, sign-in, models
   * file and session folder, so nothing here names a secret of this machine,
   * nor the pi command its settings name.
   */
  private openOnNode(request: AgentStartRequest, node: AgentNode, resume?: string): AgentSession {
    const options = this.options;
    if ((request.skills ?? []).length > 0 || mcpServersOf(request).length > 0) {
      return createRefusedSession(`an agent on worker node "${node.name}" takes no skills and no tool servers`, resume ?? null);
    }
    const model = request.model ?? options.model;
    const thinkingLevel = THINKING_LEVELS.find((level) => level === request.effort) ?? options.thinkingLevel;
    const input: Omit<WorkerInput, "cwd" | "authPath" | "modelsPath" | "agentDir" | "sessionDir"> = {
      prompt: request.prompt,
      access: accessForNode(request.access),
      ...(model === undefined ? {} : { model }),
      ...(options.preferProvider === undefined ? {} : { preferProvider: options.preferProvider }),
      ...(options.offeredModels === undefined ? {} : { offeredModels: options.offeredModels }),
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
      ...(options.bashTimeoutSecs === undefined ? {} : { bashTimeoutSecs: options.bashTimeoutSecs }),
      ...(options.useOwnSettings === undefined ? {} : { useOwnSettings: options.useOwnSettings }),
      ...(options.retry === undefined ? {} : { retry: options.retry }),
      ...(options.compact === undefined ? {} : { compact: options.compact }),
      ...(options.prune === undefined ? {} : { prune: options.prune }),
    };
    return createNodeSession({
      node,
      input: { ...input },
      ...(resume === undefined ? {} : { resume }),
      useGrant: (waitId) => this.grantUsed(waitId),
    });
  }

  private open(request: AgentStartRequest, resumeSession?: string): AgentSession {
    if (request.node !== undefined) return this.openOnNode(request, request.node, resumeSession);
    // The servers the caller names are the only ones pi connects; its own
    // `mcp.json` is never read (see the worker).
    let mcpServers: readonly AgentMcpServer[];
    try {
      mcpServers = mcpServersOf(request);
    } catch (error) {
      return createRefusedSession(messageOf(error), resumeSession ?? null);
    }
    const options = this.options;
    const home = options.home;
    const agentDir = options.agentDir ?? join(home, "harness", "pi");
    const sessionDir = options.sessionDir ?? join(agentDir, "sessions");
    const authPath = expandHome(options.authPath ?? DEFAULT_AUTH_PATH);
    const modelsPath = expandHome(options.modelsPath ?? DEFAULT_MODELS_PATH);
    const model = request.model ?? options.model;
    const skills = request.skills ?? options.skills;
    // A request's compaction (a bot's chat, with its save turn) wins over the adapter's own.
    const compact: WorkerCompact | undefined =
      request.compact === undefined
        ? options.compact
        : { at: request.compact.at, ...(request.compact.flush === undefined ? {} : { flush: request.compact.flush }) };
    const thinkingLevel = THINKING_LEVELS.find((level) => level === request.effort) ?? options.thinkingLevel;
    const input: WorkerInput = {
      prompt: request.prompt,
      cwd: request.cwd,
      authPath,
      modelsPath,
      agentDir,
      sessionDir,
      access: request.access,
      ...(mcpServers.length === 0 ? {} : { mcpServers }),
      ...(options.piCommand === undefined ? {} : { piCommand: options.piCommand }),
      piHome: home,
      ...(resumeSession === undefined ? {} : { resumeSession }),
      ...(model === undefined ? {} : { model }),
      ...(options.preferProvider === undefined ? {} : { preferProvider: options.preferProvider }),
      ...(options.offeredModels === undefined ? {} : { offeredModels: options.offeredModels }),
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
      ...(options.bashTimeoutSecs === undefined ? {} : { bashTimeoutSecs: options.bashTimeoutSecs }),
      ...(options.useOwnSettings === undefined ? {} : { useOwnSettings: options.useOwnSettings }),
      ...(options.retry === undefined ? {} : { retry: options.retry }),
      ...(compact === undefined ? {} : { compact }),
      ...(options.prune === undefined ? {} : { prune: options.prune }),
      ...(skills === undefined ? {} : { skills }),
      ...(options.secretValues === undefined ? {} : { secretValues: options.secretValues }),
      ...(options.images === undefined ? {} : { images: options.images }),
    };
    const hooks: WorkerHooks = {
      ...(options.pi === undefined ? {} : { pi: options.pi }),
      ...(options.registerProviders === undefined ? {} : { registerProviders: options.registerProviders }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.pruneNow === undefined ? {} : { pruneNow: options.pruneNow }),
      ...(options.observeResources === undefined ? {} : { observeResources: options.observeResources }),
    };
    const local =
      options.pi !== undefined ||
      options.registerProviders !== undefined ||
      options.observeResources !== undefined;
    if (local) {
      return createLocalSession({
        grants: request.access.grants,
        useGrant: (waitId) => this.grantUsed(waitId),
        run: async (io, cancel) => {
          const previous = new Map<string, string | undefined>();
          const remember = (name: string): void => {
            if (!previous.has(name)) previous.set(name, process.env[name]);
          };
          for (const name of ["BASH_ENV", "ENV"]) {
            remember(name);
            delete process.env[name];
          }
          for (const [name, value] of workerEnvironmentEntries(options.env, input)) {
            remember(name);
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
          try {
            return await runWorker(input, io as unknown as WorkerIo, cancel, hooks);
          } finally {
            for (const [name, value] of previous) {
              if (value === undefined) delete process.env[name];
              else process.env[name] = value;
            }
          }
        },
      });
    }
    return createWorkerProcessSession({
      agent: "pi",
      input,
      cwd: request.cwd,
      ...(options.env === undefined ? {} : { env: options.env }),
      useGrant: (waitId) => this.grantUsed(waitId),
      ...(options.workerProgram === undefined ? {} : { workerProgram: options.workerProgram }),
    });
  }
}

/** Creates a pi adapter with the given configuration. */
export function createPiAdapter(options: PiAdapterOptions): PiAdapter {
  return new PiAdapter(options);
}
