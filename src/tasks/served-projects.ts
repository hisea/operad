/**
 * The projects this runner serves, and which one a task works in: a task that
 * was working when its project was taken out keeps that project until it ends.
 * The one owner of both lists, in memory only; `home-settings.ts` adds and takes
 * out projects as the home's settings change.
 */

import type { Bot } from "../bots/index.ts";
import type { Clock } from "../platform/process-group.ts";
import { openProjects, type Projects } from "../projects/projects.ts";
import type { WorkerNodeHost } from "../projects/node-session.ts";
import { createMergeAttempts, type MergeAttempts } from "../projects/merge.ts";
import type { Store } from "../store/index.ts";
import type { ResolvedProjectSettings } from "./project-settings.ts";
import type { Task, Tasks } from "./types.ts";
import type { RunnerOptions, RunnerProject } from "./runner-types.ts";
import type { BotSessions } from "./bot-sessions.ts";

export interface Served {
  readonly id: string;
  readonly projects: Projects;
}

export type Site =
  | { readonly kind: "project"; readonly projects: Projects }
  | { readonly kind: "bot"; readonly bot: Bot };

export class ServedProjects {
  readonly served: Served[] = [];
  readonly byId = new Map<string, Served>();
  /** Removed projects kept only for tasks that were already working. */
  readonly retiredTasks = new Map<string, Served>();
  readonly mergeAttempts: MergeAttempts = createMergeAttempts();
  private readonly home: string;
  private readonly env: RunnerOptions["env"];
  private readonly nodes: WorkerNodeHost | undefined;

  constructor(
    options: RunnerOptions,
    private readonly store: Store,
    private readonly tasks: Tasks,
    private readonly bots: BotSessions,
    private readonly clock: (() => number) | undefined,
    private readonly timerClock: Clock | undefined,
    private readonly log: (message: string) => void,
  ) {
    this.home = options.home;
    this.env = options.env;
    this.nodes = options.nodes;
  }

  /** The project a task works in, also one taken out while it worked. */
  of(task: Task): Served | undefined {
    return this.retiredTasks.get(task.id) ?? this.byId.get(task.owner.id);
  }

  openServedProject(project: RunnerProject, settings: ResolvedProjectSettings): Served {
    const projects = openProjects({
      store: this.store,
      projectPath: project.path,
      projectId: project.id,
      settings,
      tasks: this.tasks,
      home: this.home,
      log: this.log,
      mergeAttempts: this.mergeAttempts,
      ...(this.env === undefined ? {} : { env: this.env }),
      ...(this.clock === undefined ? {} : { clock: this.clock }),
      ...(this.timerClock === undefined ? {} : { timerClock: this.timerClock }),
      ...(this.nodes === undefined ? {} : { nodes: this.nodes }),
    });
    return { id: project.id, projects };
  }

  siteFor(task: Task): Site | undefined {
    if (task.owner.type === "bot") {
      const bot = this.bots.botOf(task.owner.id);
      return bot === undefined ? undefined : { kind: "bot", bot };
    }
    const served = this.of(task);
    return served === undefined ? undefined : { kind: "project", projects: served.projects };
  }
}
