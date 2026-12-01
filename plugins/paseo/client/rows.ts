import type { TextStyle } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  fontWeights,
  isDarkTheme,
  mixColor,
  readableColor,
} from "@astrosheep/paseo-ui/theme";
import type { TaskSummary } from "../shared/tasks.js";
import { elapsedSeconds } from "../shared/tasks.js";

export { readableColor };

export function secondaryColor(colors: PluginTheme["colors"]): string {
  return readableColor(mixColor(colors.foregroundMuted, colors.foreground, 0.15), colors);
}

/** Glow only reads on dark surfaces; on light ones the lamp is just ink. */
export function isDarkSurface(colors: PluginTheme["colors"]): boolean {
  return isDarkTheme({ colors });
}

export function frameColor(colors: PluginTheme["colors"]): string {
  return mixColor(secondaryColor(colors), colors.surface0, 0.4);
}

/** Hairline between rows inside a flush card. */
export function dividerColor(colors: PluginTheme["colors"]): string {
  return isDarkSurface(colors) ? "rgba(220,235,255,0.075)" : "rgba(70,94,126,0.085)";
}

/** Done is green when the theme has one; the pilot lamp always uses this. */
export function doneColor(colors: PluginTheme["colors"]): string {
  return readableColor(colors.statusSuccess ?? secondaryColor(colors), colors);
}

export function stateColor(state: string, colors: PluginTheme["colors"]): string {
  switch (state) {
    case "running":
    case "started":
    case "waiting":
    case "queued":
    case "cancel_requested":
      return readableColor(colors.statusWarning, colors);
    case "failed":
      return readableColor(colors.statusDanger, colors);
    default:
      return secondaryColor(colors);
  }
}

export function stateLabel(state: string): string {
  return state ? state.replaceAll("_", " ").toUpperCase() : "MISSING STATE";
}

/** Human-facing compact status, without task bookkeeping jargon. */
export function stateText(state: string): string {
  switch (state) {
    case "running": return "";
    case "completed": return "✓";
    case "cancel_requested": return "cancelling";
    case "outcome_unknown": return "unknown";
    case "failed": case "cancelled": case "waiting": case "queued": case "started": return state;
    default: return "unknown";
  }
}

export const headStyle: TextStyle = { fontWeight: fontWeights.semibold };

/** Snapshot only. A creation time without an end is not an elapsed duration. */
export function formatElapsed(task: TaskSummary): string | undefined {
  if (task.state === "started") return undefined;
  const seconds = elapsedSeconds(task);
  if (seconds === undefined) return undefined;
  return formatSeconds(seconds);
}

export function formatSeconds(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

export function taskStateLabel(task: TaskSummary): string {
  return task.exitCode === undefined ? stateLabel(task.state) : `${stateLabel(task.state)} · exit ${task.exitCode}`;
}
