import type { TextStyle } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { TaskSummary } from "../shared/tasks.js";
import { elapsedSeconds } from "../shared/tasks.js";

type RGB = [number, number, number];
export function rgb(color: string | undefined): RGB | undefined {
  if (!color) return undefined;
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(color)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map(c => c + c).join("") : hex;
    return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16)) as RGB;
  }
  const match = /^rgba?\(\s*([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)/.exec(color);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

/** Precompute opaque colors: never fade the whole panel (including its text). */
export function mixColor(color: string, toward: string, amount: number): string {
  const a = rgb(color), b = rgb(toward);
  if (!a || !b) return color;
  return `#${a.map((value, i) => Math.round(value + (b[i]! - value) * amount).toString(16).padStart(2, "0")).join("")}`;
}

function luminance(color: RGB): number {
  const linear = color.map(value => {
    const s = value / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
}

/** Preserve the theme hue, darkening/lightening only when host tokens are too pale. */
export function readableColor(color: string, colors: PluginTheme["colors"], target = 4.5): string {
  const surface = rgb(colors.surface0);
  if (!surface || !rgb(color)) return color;
  const background = luminance(surface);
  for (let step = 0; step <= 20; step++) {
    const candidate = mixColor(color, colors.foreground, step / 20);
    const value = luminance(rgb(candidate)!);
    if ((Math.max(value, background) + 0.05) / (Math.min(value, background) + 0.05) >= target) return candidate;
  }
  return colors.foreground;
}

export function secondaryColor(colors: PluginTheme["colors"]): string {
  return readableColor(mixColor(colors.foregroundMuted, colors.foreground, 0.15), colors);
}

/** Glow only reads on dark surfaces; on light ones the lamp is just ink. */
export function isDarkSurface(colors: PluginTheme["colors"]): boolean {
  const surface = rgb(colors.surface0);
  return surface ? luminance(surface) < 0.2 : false;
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

/** Cross-platform monospace: SF Mono first on web matches the native macOS terminal face. */
export function monoFont(platform: "ios" | "android" | "web"): string {
  if (platform === "ios") return "Menlo";
  if (platform === "android") return "monospace";
  return '"SF Mono", SFMono-Regular, Menlo, ui-monospace, Consolas, monospace';
}

export function uiFont(platform: "ios" | "android" | "web"): string | undefined {
  return platform === "web" ? '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif' : undefined;
}

/** The three card type tokens. Command and body stay monospace; meters and headings use the crisp UI sans face. */
export const headStyle: TextStyle = { fontWeight: "600" };
export function typeStyle(platform: "ios" | "android" | "web", kind: "title" | "body" | "meta", prose = false): TextStyle {
  const sans = prose || kind === "meta";
  return { ...(sans ? (uiFont(platform) ? { fontFamily: uiFont(platform) } : {}) : { fontFamily: monoFont(platform), letterSpacing: -0.15 }),
    fontSize: kind === "title" || kind === "body" ? 13 : 11.5,
    lineHeight: kind === "meta" ? 16 : 17.5, fontWeight: prose ? "600" : "400",
    ...(kind === "meta" ? { fontVariant: ["tabular-nums"] } : {}) };
}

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
