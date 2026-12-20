/**
 * The tools for scheduled tasks (ADR 0002 D7): list them with the rule, the
 * next time and the latest runs, pause and go on, change the time. Ending one
 * is `close_task`. Pausing stops no run that is going; going on makes up no
 * time missed while paused.
 */

import { readStart } from "../tasks/schedule.ts";
import { listScheduled, type ScheduledView } from "../tasks/scheduled.ts";
import {
  receipt,
  schema,
  startWaiting,
  string,
  taskNamed,
  text,
  visible,
  type ToolContext,
  type ToolDefinition,
} from "./tools.ts";

const time = (at: number): string => new Date(at).toISOString();

/** A scheduled task as the tools say it: times as dates with their offset. */
export function scheduledJson(project: string, view: ScheduledView): Record<string, unknown> {
  const zone = view.start.kind === "calendar" ? view.start.zone : undefined;
  return {
    task: view.id,
    project,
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

function listScheduledTasks(_args: Record<string, unknown>, context: ToolContext): unknown {
  return {
    scheduled: visible(context).flatMap((project) =>
      listScheduled(project.projects.tasks.list({ owner: { type: "project", id: project.id } })).map(
        (view) => scheduledJson(project.id, view),
      ),
    ),
  };
}

function pauseScheduled(args: Record<string, unknown>, context: ToolContext): unknown {
  const { task, project } = taskNamed(context, text(args.task));
  project.projects.tasks.pause(task.id);
  return receipt(project, task.id);
}

function resumeScheduled(args: Record<string, unknown>, context: ToolContext): unknown {
  const { task, project } = taskNamed(context, text(args.task));
  project.projects.tasks.resume(task.id);
  return receipt(project, task.id);
}

function changeSchedule(args: Record<string, unknown>, context: ToolContext): unknown {
  const { task, project } = taskNamed(context, text(args.task));
  project.projects.tasks.reschedule(task.id, readStart(args.start));
  startWaiting(context, project);
  return receipt(project, task.id);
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
