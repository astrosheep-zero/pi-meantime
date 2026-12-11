import { isActiveTask, type TaskSummary } from "./tasks.ts";

export type PillTone = "run" | "ok" | "bad" | "neutral";

export interface PillPresentation {
  readonly visible: boolean;
  readonly tone: PillTone;
  readonly label: string;
  readonly title: string;
  readonly activeCount: number;
  readonly failedCount: number;
  readonly total: number;
}

function isFailedTask(task: TaskSummary): boolean {
  return !isActiveTask(task) && (task.state === "failed" || Boolean(task.exitCode));
}

/** Pure composer-pill presentation derived from an agent's folded background tasks. */
export function pillPresentation(tasks: readonly TaskSummary[]): PillPresentation {
  const total = tasks.length;
  if (total === 0) {
    return { visible: false, tone: "neutral", label: "bg", title: "Background tasks", activeCount: 0, failedCount: 0, total: 0 };
  }
  const activeCount = tasks.filter(isActiveTask).length;
  const failedCount = tasks.filter(isFailedTask).length;
  const noun = total === 1 ? "background task" : "background tasks";
  if (activeCount > 0) {
    return {
      visible: true,
      tone: "run",
      label: `${activeCount} running`,
      title: `${activeCount} running · ${total} ${noun}`,
      activeCount,
      failedCount,
      total,
    };
  }
  if (failedCount > 0) {
    return {
      visible: true,
      tone: "bad",
      label: failedCount === total ? `${failedCount} failed` : `${total} bg · ${failedCount} failed`,
      title: `${failedCount} failed of ${total} ${noun}`,
      activeCount: 0,
      failedCount,
      total,
    };
  }
  const hasCompleted = tasks.some(task => task.state === "completed" && !task.exitCode);
  return {
    visible: true,
    tone: hasCompleted ? "ok" : "neutral",
    label: `${total} bg`,
    title: `${total} ${noun}`,
    activeCount: 0,
    failedCount: 0,
    total,
  };
}
