import { sortTasks, type TaskSummary } from "./tasks.ts";

/** Use the same running set for the composer count and its popover. */
export function pillPresentation(tasks: readonly TaskSummary[]) {
  const running = sortTasks(tasks.filter(task => task.state === "running" && task.endedAt === undefined));
  const count = running.length;
  return {
    tasks: running,
    visible: count > 0,
    label: String(count),
    title: `${count} background task${count === 1 ? "" : "s"} running`,
  };
}

export type PillPresentation = ReturnType<typeof pillPresentation>;
