/**
 * The home's settings while the server runs (ADR 0002 D8, D9): the files are
 * watched, one that changed is read again and applied to the tasks, the chats
 * and the projects, and one that cannot be read is said once and changes
 * nothing. The runner's one place that adds or takes out a project and that
 * saves the bots of `bots.json`; a bot changed over HTTP comes in by `botEffects`.
 */

import {
  agentSettingsFor,
  agentsSettingsPath,
  defaultAgentNames,
  readAgentsSettings,
  type AgentAdapter,
  type AgentsSettings,
} from "../agents/index.ts";
import {
  botChatInput,
  botsSettingsPath,
  botsSignature,
  listBots,
  readHomeBots,
  removeBot,
  saveBot,
  takeBotOut,
  type Bot,
  type BotEffects,
} from "../bots/index.ts";
import type { Chats } from "../chats/types.ts";
import type { Clock } from "../platform/process-group.ts";
import { messageOf } from "../platform/support.ts";
import { watchFile, type FileWatchOptions } from "../platform/watch.ts";
import { ensureProjectBriefs } from "../projects/brief.ts";
import {
  homeProjectsPath,
  servedProjectsFact,
  readHomeProjects,
  type HomeProject,
} from "../projects/home-projects.ts";
import type { WorkerNodeHost } from "../projects/node-session.ts";
import { workerNodeRefusal } from "../projects/worker-nodes.ts";
import type { Store } from "../store/index.ts";
import {
  projectSettingsPath,
  readProjectSettings,
  readProjectSettingsSync,
  type ResolvedProjectSettings,
} from "./project-settings.ts";
import type { Tasks } from "./types.ts";
import type { RunnerOptions } from "./runner-types.ts";
import { isBotArray, type BotSessions } from "./bot-sessions.ts";
import type { Served, ServedProjects } from "./served-projects.ts";
import { oneVisibleLine } from "./one-line.ts";

function projectsSignature(projects: readonly { readonly id: string; readonly path: string }[]): string {
  return JSON.stringify(projects.map((project) => [project.id, project.path]));
}

interface ReloadState {
  running: boolean;
  again: boolean;
}

/** Says what is wrong with a settings file, once until it changes. */
export class SettingsNotes {
  private readonly invalidLogged = new Map<string, string>();
  private readonly ignoredLogged = new Set<string>();

  constructor(
    private readonly nodes: WorkerNodeHost | undefined,
    private readonly log: (message: string) => void,
  ) {}

  reportWorkerNodes(projectPath: string, settings: ResolvedProjectSettings): void {
    const refusal = workerNodeRefusal(settings, this.nodes?.known() ?? []);
    if (refusal !== undefined) this.reportInvalid(projectSettingsPath(projectPath), refusal);
  }

  reportInvalid(path: string, message: string): void {
    const text = message.includes(path) ? message : `${path}: ${message}`;
    const line = oneVisibleLine(text);
    if (this.invalidLogged.get(path) === line) return;
    this.invalidLogged.set(path, line);
    this.log(line);
  }

  /** A file no longer read: its next problem is said again. */
  forget(path: string): void {
    this.invalidLogged.delete(path);
  }

  /** Says once for a file which of its settings the server no longer reads. */
  reportIgnored(path: string, ignored: readonly string[] | undefined): void {
    if (ignored === undefined || this.ignoredLogged.has(path)) return;
    this.ignoredLogged.add(path);
    this.log(`settings ignored in ${path}: ${ignored.join(", ")}`);
  }

  noteGoodRead(path: string): void {
    if (!this.invalidLogged.delete(path)) return;
    this.log(`settings read again: ${path}`);
  }
}

/** The parts of the runner a settings change reaches. */
interface SettingsReach {
  readonly adapters: AgentAdapter[];
  readonly agentsSettings: AgentsSettings;
  readonly watchClock: Clock | undefined;
  readonly notes: SettingsNotes;
  readonly store: Store;
  readonly tasks: Tasks;
  readonly chats: Chats;
  readonly projects: ServedProjects;
  readonly bots: BotSessions;
  readonly clock: (() => number) | undefined;
  readonly log: (message: string) => void;
  readonly schedule: () => void;
  readonly isClosed: () => boolean;
}

export class HomeSettings {
  private readonly watchOptions: FileWatchOptions | undefined;
  private readonly adaptersFor:
    | ((names: readonly string[], settings: AgentsSettings) => readonly AgentAdapter[])
    | undefined;
  adapters: AgentAdapter[];
  agentsSettings: AgentsSettings;
  private readonly projectUnwatches = new Map<string, () => void>();
  private readonly homeUnwatches: (() => void)[] = [];
  private readonly reloads = new Map<string, ReloadState>();
  private readonly reloading = new Set<Promise<void>>();
  private projectsKey = "";
  private readonly home: string;
  private readonly nodes: WorkerNodeHost | undefined;
  private readonly notes: SettingsNotes;
  private readonly store: Store;
  private readonly tasks: Tasks;
  private readonly chats: Chats;
  private readonly projects: ServedProjects;
  private readonly bots: BotSessions;
  private readonly clock: (() => number) | undefined;
  private readonly log: (message: string) => void;
  private readonly schedule: () => void;
  private readonly isClosed: () => boolean;

  constructor(options: RunnerOptions, reach: SettingsReach) {
    this.home = options.home;
    this.nodes = options.nodes;
    this.adaptersFor = options.adaptersFor;
    this.projectsKey = projectsSignature(options.projects);
    this.adapters = reach.adapters;
    this.agentsSettings = reach.agentsSettings;
    this.notes = reach.notes;
    this.store = reach.store;
    this.tasks = reach.tasks;
    this.chats = reach.chats;
    this.projects = reach.projects;
    this.bots = reach.bots;
    this.clock = reach.clock;
    this.log = reach.log;
    this.schedule = reach.schedule;
    this.isClosed = reach.isClosed;
    const watchClock = reach.watchClock;
    this.watchOptions = {
      ...(options.watchOptions ?? {}),
      ...(options.watchOptions?.clock === undefined && watchClock !== undefined
        ? { clock: watchClock }
        : {}),
    };
  }

  readonly botEffects: BotEffects = {
    applied: (bot, before) => this.botApplied(bot, before),
    removed: (id) => this.chats.stop(`bot-${id}`),
    unended: (id) => this.unendedTasksOf(id),
  };

  private unendedTasksOf(id: string): number {
    return this.tasks
      .list({ owner: { type: "bot", id } })
      .filter((task) => task.state !== "done" && task.state !== "closed").length;
  }

  /** A bot made or changed through HTTP: its task queue now, and its chat when it already has one. */
  private async botApplied(bot: Bot, before: Bot | undefined): Promise<void> {
    this.bots.applyBotSettings(bot);
    if (before === undefined) return;
    const chat = await this.chats.get(`bot-${bot.id}`);
    if (chat === undefined) return;
    try {
      // A reply in progress keeps what it started with; the next message gets the new settings.
      this.chats.configure(chat.id, botChatInput(bot, this.home, this.bots.botsList()));
    } catch (error) {
      this.log(`bot ${bot.id}: its chat keeps its earlier settings: ${messageOf(error)}`);
    }
  }

  watchHome(): void {
    const home = this.home;
    this.homeUnwatches.push(
      watchFile(
        agentsSettingsPath(home),
        () => {
          this.queueReload(`agents:${home}`, () => this.reloadAgents(home));
        },
        this.watchOptions,
      ),
      watchFile(
        homeProjectsPath(home),
        () => {
          this.queueReload(`projects:${home}`, () => this.reloadProjects(home));
        },
        this.watchOptions,
      ),
      watchFile(
        botsSettingsPath(home),
        () => {
          this.queueReload(`bots:${home}`, () => this.reloadBots(home));
        },
        this.watchOptions,
      ),
    );
  }

  watchProject(served: Served): void {
    const stop = watchFile(
      projectSettingsPath(served.projects.projectPath),
      () => {
        this.queueReload(`project:${served.id}:${served.projects.projectPath}`, () =>
          this.reloadProject(served),
        );
      },
      this.watchOptions,
    );
    const previous = this.projectUnwatches.get(served.id);
    if (previous !== undefined) previous();
    this.projectUnwatches.set(served.id, stop);
  }

  private queueReload(key: string, run: () => Promise<void>): void {
    let state = this.reloads.get(key);
    if (state === undefined) {
      state = { running: false, again: false };
      this.reloads.set(key, state);
    }
    state.again = true;
    if (state.running) return;
    state.running = true;
    const finished = new Promise<void>((resolve) => {
      queueMicrotask(() => {
        void this.drainReload(key, state, run).finally(() => {
          this.reloading.delete(finished);
          resolve();
        });
      });
    });
    this.reloading.add(finished);
  }

  private async drainReload(
    key: string,
    state: ReloadState,
    run: () => Promise<void>,
  ): Promise<void> {
    try {
      while (state.again && !this.isClosed()) {
        state.again = false;
        try {
          await run();
        } catch (error) {
          this.log(`reading settings failed: ${oneVisibleLine(messageOf(error))}`);
        }
      }
    } finally {
      state.running = false;
      if (this.reloads.get(key) === state && !state.again) this.reloads.delete(key);
    }
  }

  private async reloadAgents(home: string): Promise<void> {
    if (this.isClosed()) return;
    const path = agentsSettingsPath(home);
    const read = await readAgentsSettings(home);
    if (this.isClosed()) return;
    if (!read.ok) {
      this.notes.reportInvalid(path, read.message);
      return;
    }
    this.notes.noteGoodRead(path);
    if (JSON.stringify(read.settings) === JSON.stringify(this.agentsSettings)) return;
    this.applyAgentsSettings(read.settings);
    this.log(`settings changed: ${path}`);
  }

  private applyAgentsSettings(settings: AgentsSettings): void {
    this.agentsSettings = settings;
    this.tasks.setAgentsSettings(settings);
    this.chats.setAgentsSettings(settings);
    if (this.adaptersFor !== undefined) {
      const next = [...this.adaptersFor(defaultAgentNames(settings), settings)];
      this.adapters = next;
      this.chats.setAdapters(next);
    } else {
      for (const adapter of this.adapters) {
        adapter.setModel?.(agentSettingsFor(settings, adapter.name).model);
      }
    }
    this.schedule();
  }

  private async reloadProject(served: Served): Promise<void> {
    if (this.isClosed()) return;
    const path = projectSettingsPath(served.projects.projectPath);
    const read = await readProjectSettings(served.projects.projectPath);
    if (this.isClosed()) return;
    if (this.projects.byId.get(served.id) !== served || !this.projects.served.includes(served)) return;
    if (!read.ok) {
      this.notes.reportInvalid(path, read.message);
      return;
    }
    this.notes.reportIgnored(path, read.ignored);
    const refusal = workerNodeRefusal(read.settings, this.nodes?.known() ?? []);
    if (refusal !== undefined) this.notes.reportInvalid(path, refusal);
    else this.notes.noteGoodRead(path);
    if (JSON.stringify(served.projects.settings()) === JSON.stringify(read.settings)) return;
    // The tasks first: a check they take out of its line must not be let start.
    this.tasks.setProjectSettings(served.id, read.settings);
    served.projects.applySettings(read.settings);
    this.log(`settings changed: ${path}`);
    this.schedule();
  }

  private async reloadBots(home: string): Promise<void> {
    if (this.isClosed()) return;
    const path = botsSettingsPath(home);
    const read = await readHomeBots(home);
    if (this.isClosed()) return;
    if (!read.ok) {
      this.notes.reportInvalid(path, read.message);
      return;
    }
    this.notes.noteGoodRead(path);
    if (botsSignature(read.bots) === botsSignature(this.bots.botsList())) return;
    const options = {
      store: this.store,
      home,
      ...(this.clock === undefined ? {} : { clock: this.clock }),
    };
    for (const given of read.bots) {
      const saved = saveBot(options, {
        id: given.id,
        name: given.name,
        folder: given.folder,
        agent: given.agent,
        ...(given.model === undefined ? {} : { model: given.model }),
        ...(given.effort === undefined ? {} : { effort: given.effort }),
        ...(given.access === undefined ? {} : { access: given.access }),
        ...(given.keepRunsDays === undefined ? {} : { keepRunsDays: given.keepRunsDays }),
        ...(given.autoReview === true ? { autoReview: true } : {}),
        ...(given.dreaming === true ? { dreaming: true } : {}),
        skillPaths: given.skillPaths,
        ...(given.mcpServers === undefined ? {} : { mcpServers: given.mcpServers }),
      });
      this.bots.applyBotSettings(saved);
    }
    // A bot taken out of the file by hand is taken out of the lists, as DELETE does.
    const wanted = new Set(read.bots.map((bot) => bot.id));
    for (const bot of listBots(this.store)) {
      if (wanted.has(bot.id)) continue;
      const stays = await takeBotOut({ remove: (id) => removeBot(this.store, id) }, this.botEffects, bot.id);
      if (stays !== undefined) this.log(`${path}: ${stays}, so it stays although the file no longer names it`);
    }
    if (this.bots.botsSource !== undefined && isBotArray(this.bots.botsSource)) {
      this.bots.botsSource = undefined;
    }
    this.log(`settings changed: ${path}`);
    this.schedule();
  }

  private async reloadProjects(home: string): Promise<void> {
    if (this.isClosed()) return;
    const path = homeProjectsPath(home);
    const read = await readHomeProjects(home);
    if (this.isClosed()) return;
    if (!read.ok) {
      this.notes.reportInvalid(path, read.message);
      return;
    }
    this.notes.noteGoodRead(path);
    const key = projectsSignature(read.projects);
    if (key === this.projectsKey) return;
    this.projectsKey = key;
    const wanted = new Map<string, HomeProject>(
      read.projects.map((project) => [project.id, project]),
    );
    for (const served of [...this.projects.served]) {
      const target = wanted.get(served.id);
      if (target === undefined || target.path !== served.projects.projectPath) {
        this.removeServed(served);
      }
    }
    for (const project of read.projects) {
      if (this.projects.served.some((served) => served.id === project.id)) continue;
      const settingsRead = readProjectSettingsSync(project.path);
      if (!settingsRead.ok) {
        this.notes.reportInvalid(projectSettingsPath(project.path), settingsRead.message);
      } else {
        this.notes.reportWorkerNodes(project.path, settingsRead.settings);
        this.notes.reportIgnored(projectSettingsPath(project.path), settingsRead.ignored);
      }
      try {
        ensureProjectBriefs(project.path, this.log);
      } catch (error) {
        this.log(`writing the brief in ${project.path} failed: ${messageOf(error)}`);
      }
      const served = this.projects.openServedProject(project, settingsRead.settings);
      this.projects.byId.set(project.id, served);
      this.tasks.setProjectSettings(project.id, settingsRead.settings);
      this.projects.served.push(served);
      this.watchProject(served);
    }
    // The apps read the projects again: a change made by hand is told as well as one made by a question.
    this.store.append([servedProjectsFact()]);
    this.log(`settings changed: ${path}`);
    this.schedule();
  }

  private removeServed(served: Served): void {
    const index = this.projects.served.indexOf(served);
    if (index >= 0) this.projects.served.splice(index, 1);
    const stop = this.projectUnwatches.get(served.id);
    if (stop !== undefined) {
      stop();
      this.projectUnwatches.delete(served.id);
    }
    this.notes.forget(projectSettingsPath(served.projects.projectPath));
    for (const task of this.tasks.list({
      owner: { type: "project", id: served.id },
      state: "working",
    })) {
      this.projects.retiredTasks.set(task.id, served);
    }
    this.projects.byId.delete(served.id);
    this.tasks.unserveProject(served.id);
  }

  async settled(): Promise<void> {
    while (this.reloading.size > 0) await Promise.all([...this.reloading]);
  }

  /** Stops watching every file. */
  unwatch(): void {
    for (const stop of this.homeUnwatches.splice(0)) stop();
    for (const stop of this.projectUnwatches.values()) stop();
    this.projectUnwatches.clear();
  }
}
