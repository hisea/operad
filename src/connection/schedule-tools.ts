/**
 * The tools for scheduled tasks (ADR 0002 D7): list them with the rule, the
 * next time and the latest runs, pause and go on, change the time. Ending one
 * is `close_task`. Pausing stops no run that is going; going on makes up no
 * time missed while paused.
 */

import { readStart } from "../tasks/schedule.ts";
import { listScheduled, type ScheduledView } from "../tasks/scheduled.ts";
import type { Task, Tasks } from "../tasks/types.ts";
import {
  ownBotTask,
  receipt,
  schema,
  startWaiting,
  string,
  taskNamed,
  text,
  ToolRefused,
  visible,
  whereIs,
  type ServedProject,
  type ToolContext,
  type ToolDefinition,
} from "./tools.ts";

const time = (at: number): string => new Date(at).toISOString();

/** A scheduled task as the tools say it: times as dates with their offset. */
export function scheduledJson(view: ScheduledView): Record<string, unknown> {
  const zone = view.start.kind === "calendar" ? view.start.zone : undefined;
  return {
    task: view.id,
    ...(view.owner.type === "bot" ? { bot: view.owner.id } : { project: view.owner.id }),
    ...(view.title === undefined ? {} : { title: view.title }),
    rule: view.rule,
    ...(zone === undefined ? {} : { zone }),
    paused: view.paused,
    confirmed: view.confirmed,
    ...(view.next === undefined ? {} : { next: time(view.next) }),
    ...(view.lastSkip === undefined ? {} : { last_skip: view.lastSkip }),
    runs_total: view.runCount,
    runs: view.runs.map((run) => ({
      task: run.id,
      state: run.state,
      started: time(run.startedAt),
      ...(run.result === undefined ? {} : { result: run.result }),
    })),
  };
}

/** True for a task the session of a bot may manage: its own, or one it opened. */
function openedBySession(context: ToolContext, task: Task): boolean {
  return task.opener.type === "session" && task.opener.id === context.grant.session;
}

function listScheduledTasks(_args: Record<string, unknown>, context: ToolContext): unknown {
  const bot = context.grant.bot;
  const scheduled: Record<string, unknown>[] = [];
  if (bot !== undefined && context.tasks !== undefined) {
    // A bot's own tasks, never another bot's.
    const all = context.tasks.list({ owner: { type: "bot", id: bot } });
    for (const view of listScheduled(all)) scheduled.push(scheduledJson(view));
  }
  for (const project of visible(context)) {
    const all = project.projects.tasks.list({ owner: { type: "project", id: project.id } });
    for (const view of listScheduled(all)) {
      // A bot sees, of a project's, only what it opened.
      const task = all.find((item) => item.id === view.id);
      if (bot !== undefined && (task === undefined || !openedBySession(context, task))) continue;
      scheduled.push(scheduledJson(view));
    }
  }
  return { scheduled };
}

interface Managed {
  readonly task: Task;
  readonly tasks: Tasks;
  readonly project?: ServedProject | undefined;
}

/** A scheduled task the session may manage: a bot only its own and the ones it opened. */
function managed(context: ToolContext, id: string): Managed {
  const own = ownBotTask(context, id);
  if (own !== undefined && context.tasks !== undefined) return { task: own, tasks: context.tasks };
  const { task, project } = taskNamed(context, id);
  if (context.grant.bot !== undefined && !openedBySession(context, task)) {
    throw new ToolRefused(`there is no task "${id}"`);
  }
  return { task, tasks: project.projects.tasks, project };
}

function receiptOf(found: Managed): unknown {
  if (found.project !== undefined) return receipt(found.project, found.task.id);
  const task = found.tasks.get(found.task.id) ?? found.task;
  return { task: task.id, ...whereIs(task) };
}

function pauseScheduled(args: Record<string, unknown>, context: ToolContext): unknown {
  const found = managed(context, text(args.task));
  found.tasks.pause(found.task.id);
  return receiptOf(found);
}

function resumeScheduled(args: Record<string, unknown>, context: ToolContext): unknown {
  const found = managed(context, text(args.task));
  found.tasks.resume(found.task.id);
  return receiptOf(found);
}

function changeSchedule(args: Record<string, unknown>, context: ToolContext): unknown {
  const found = managed(context, text(args.task));
  found.tasks.reschedule(found.task.id, readStart(args.start));
  if (found.project !== undefined) startWaiting(context, found.project);
  return receiptOf(found);
}

const TASK = { task: string("The id of the scheduled task, as list_scheduled gives it.") };

export const SCHEDULE_TOOLS: readonly ToolDefinition[] = [
  {
    name: "list_scheduled",
    description:
      "List the scheduled tasks: each one's rule, whether it is paused, the next time it opens a run, and its latest runs with how they ended. To end one, use close_task.",
    inputSchema: schema({}),
    run: listScheduledTasks,
  },
  {
    name: "pause_scheduled",
    description:
      "Pause a scheduled task: it opens no run until it goes on. A run that is going is not stopped.",
    inputSchema: schema(TASK, ["task"]),
    run: pauseScheduled,
  },
  {
    name: "resume_scheduled",
    description:
      "Let a paused scheduled task go on. The times that came while it was paused are not made up.",
    inputSchema: schema(TASK, ["task"]),
    run: resumeScheduled,
  },
  {
    name: "change_schedule",
    description:
      'Give a scheduled task a new rule, such as {"days": ["mon","wed"], "time": "18:30", "zone": "Europe/Paris"}. Days are mon to sun or 1 to 7; the zone is an IANA name, by default the computer\'s.',
    inputSchema: schema(
      {
        ...TASK,
        start: {
          type: "object",
          description:
            'The new rule: {"days": [...], "time": "HH:MM", "zone": "<IANA name>"}. The runs already opened are kept.',
        },
      },
      ["task", "start"],
    ),
    run: changeSchedule,
  },
];

export const SCHEDULE_TOOL_NAMES: readonly string[] = SCHEDULE_TOOLS.map((tool) => tool.name);
