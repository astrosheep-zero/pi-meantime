import type { PluginTheme } from "@getpaseo/plugin";
import {
  bgImageStyle,
  hairlineWidth,
  type BackgroundLayer,
  type PluginPlatform,
} from "@astrosheep/paseo-ui/theme";
import type { ViewStyle } from "react-native";
import type { TaskSummary } from "../shared/tasks.js";
import { isDarkSurface, secondaryColor } from "./rows.js";
import { GRAIN_DARK, GRAIN_LIGHT } from "./grain.js";

type Colors = PluginTheme["colors"];
export type Tone = "ok" | "bad" | "run" | "neutral";
export type WaitOutcome = "timeout" | "interrupted";

export function taskTone(task: Pick<TaskSummary, "state" | "exitCode">, outcome?: WaitOutcome): Tone {
  if (outcome) return outcome === "timeout" ? "run" : "neutral";
  if (task.state === "failed" || (task.exitCode !== undefined && task.exitCode !== 0)) return "bad";
  if (task.state === "completed") return "ok";
  if (["running", "started", "waiting", "queued", "cancel_requested"].includes(task.state)) return "run";
  return "neutral";
}
export function toneColor(tone: Tone, colors: Colors): string {
  const dark = isDarkSurface(colors);
  return tone === "ok" ? (colors.statusSuccess ?? secondaryColor(colors))
    : tone === "bad" ? (dark ? "#f07161" : "#d2362a")
    : tone === "run" ? (dark ? "#7ec0ee" : "#2672b8")
    : secondaryColor(colors);
}
export function toneRgb(tone: Tone, colors: Colors): string {
  const dark = isDarkSurface(colors);
  if (tone === "run") return dark ? "126,192,238" : "38,114,184";
  if (tone === "bad") return dark ? "240,113,97" : "210,54,42";
  if (tone === "ok") return dark ? "160,178,198" : "118,136,160";
  return dark ? "126,192,238" : "38,114,184";
}

/** Ticks on the time rule under each task row; 8-tick majors. */
export const RULE_TICKS = 32;
/** Lamp ring (9px) plus the row gap: where row text, rules and drawers start. */
export const ROW_INSET = 17;
/**
 * How many ticks are lit after `seconds`: logarithmic, so a minute already reads,
 * ten minutes reach half and two hours fill the rule. Unknown time lights none.
 */
export function ruleLit(seconds: number | undefined, ticks = RULE_TICKS): number {
  if (seconds === undefined) return 0;
  return Math.min(ticks, Math.max(1, Math.ceil(ticks * Math.log1p(seconds / 60) / Math.log1p(120))));
}

/**
 * The rail every meantime card shares: a quiet sheet of frosted quartz lying
 * in the same plane and value range as Square's slate slip. Material, not
 * contrast, tells them apart:
 * 1. a fine quartz grain tile under a flat veil — web only, Fabric drops url();
 * 2. a faint cool frost falling straight down — the same overhead light as Square;
 * 3. the task's tone as a dim lamp under the frost, only when there is a tone.
 * One cool hairline, a half-pixel catchlight above and shade below; no cast shadow.
 * Fabric only listens to `experimental_backgroundImage` and silently drops the
 * web spelling, so the stack is emitted per platform.
 */
export function glassChrome(colors: Colors, platform: PluginPlatform, tone?: Tone): ViewStyle {
  const dark = isDarkSurface(colors);
  // Distinct cool ice-blue quartz on light themes so Meantime never collides with Square's neutral stone.
  const base = dark ? "#1f2227" : "#edf3fb";
  const layers: BackgroundLayer[] = [
    {
      image: dark
        ? "linear-gradient(180deg, rgba(225,238,255,0.022), rgba(225,238,255,0) 60%)"
        : "linear-gradient(180deg, rgba(255,255,255,0.44), rgba(255,255,255,0) 60%)",
    },
  ];
  if (tone !== undefined && tone !== "neutral") {
    const tint = toneRgb(tone, colors);
    const alpha = tone === "ok" ? (dark ? 0.03 : 0.02) : (dark ? 0.07 : 0.045);
    layers.push({
      image: `radial-gradient(120px 48px at 16px 18px, rgba(${tint},${alpha}), rgba(${tint},0) 74%)`,
    });
  }
  // Same restraint as Square's slip: the grain shows through a flat veil of the base.
  const veil = dark ? "rgba(31,34,39,0.72)" : "rgba(237,243,251,0.72)";
  if (platform === "web") {
    layers.push(
      { image: `linear-gradient(${veil}, ${veil})` },
      { image: `url(${dark ? GRAIN_DARK : GRAIN_LIGHT})`, size: "64px 64px" },
    );
  }
  return {
    borderRadius: 6.5,
    borderWidth: hairlineWidth,
    borderColor: dark ? "#33383f" : "#cdd9ea",
    backgroundColor: base,
    boxShadow: dark
      ? "inset 0 0.5px 0 rgba(225,238,255,0.06), inset 0 -0.5px 0 rgba(0,0,0,0.14)"
      : "inset 0 0.5px 0 rgba(255,255,255,0.85), inset 0 -0.5px 0 rgba(70,94,126,0.05)",
    ...bgImageStyle(platform, layers),
    paddingHorizontal: 12,
    paddingVertical: 7,
  } as ViewStyle;
}
