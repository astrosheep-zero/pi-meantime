import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { hairlineWidth, hitSlop } from "@astrosheep/paseo-ui/theme";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View, type TextStyle } from "react-native";
import type { TaskSummary } from "../shared/tasks.js";
import { isActiveTask, outputPreview, taskCommand, taskElapsedSeconds, taskTicks, waitWindowLit, type TimeHorizon, type WaitWindow } from "../shared/tasks.js";
import { Card, TintedCard, taskTone, toneColor, toneRgb, type Tone, type WaitOutcome } from "./card.js";
import { ROW_INSET, RULE_TICKS, ruleLit } from "./chrome.js";
import { dividerColor, doneColor, formatSeconds, frameColor, isDarkSurface, secondaryColor, stateColor, stateText, taskStateLabel, headStyle } from "./rows.js";
import { typography } from "./typography.js";

type Colors = PluginTheme["colors"];
type Layout = { compact: boolean; platform: "ios" | "android" | "web" };

/**
 * The pilot lamp, Meantime's seal (Square's is the ■): a bead inside a fine ring.
 * The bead glows only on dark glass and only while there is a live tone; settled work is plain ink.
 */
export function Pip({ tone, colors }: { tone: Tone; colors: Colors }) {
  const ink = tone === "ok" || tone === "neutral" ? frameColor(colors) : toneColor(tone, colors);
  const rgb = toneRgb(tone, colors), dark = isDarkSurface(colors);
  const ring = tone === "ok" || tone === "neutral" ? dividerColor(colors) : `rgba(${rgb},${dark ? 0.42 : 0.34})`;
  const glow = dark && (tone === "run" || tone === "bad") ? `0 0 6px rgba(${rgb},0.5)` : undefined;
  return <View style={{ width: 9, height: 9, borderRadius: 4.5, borderWidth: 0.75, borderColor: ring, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
    <View style={{ width: 4.5, height: 4.5, borderRadius: 2.25, backgroundColor: ink, boxShadow: glow }} />
  </View>;
}

/**
 * Meantime's line (Square's is the vertical guide): time runs sideways. Lit ticks are the
 * task's elapsed time in its tone, frozen once it settles; no clock, no lit ticks.
 */
export function TimeRule({ lit, tone, colors, style }: { lit: number; tone: Tone; colors: Colors; style?: object }) {
  const dark = isDarkSurface(colors);
  const on = tone === "ok" || tone === "neutral" ? secondaryColor(colors) : toneColor(tone, colors);
  const off = dark ? "rgba(220,235,255,0.16)" : "rgba(70,94,126,0.19)";
  const rail = dark ? "rgba(220,235,255,0.11)" : "rgba(70,94,126,0.14)";
  // A fixed gauge (8px pitch) with a quiet continuous baseline rail so short elapsed ticks read as a real scale.
  return <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", height: 5, width: (RULE_TICKS - 1) * 8 + 1, maxWidth: "100%", borderBottomWidth: hairlineWidth, borderBottomColor: rail, ...style }}>
    {Array.from({ length: RULE_TICKS }, (_, i) => <View key={i} style={{ width: 1, height: i % 8 === 0 ? 4 : 2.5, backgroundColor: i < lit ? on : off }} />)}
  </View>;
}
/**
 * The rule under a task row. Wait cards measure the wait itself: a linear
 * window filling to the timeout, frozen where the task settled mid-wait.
 * Everywhere else it is the task's elapsed time on the log scale, frozen
 * with the card's horizon. The row number shares the same clock.
 */
function TaskRule({ task, tone, colors, grouped, horizon, wait }: { task: TaskSummary; tone: Tone; colors: Colors; grouped: boolean; horizon: TimeHorizon; wait?: WaitWindow }) {
  const linear = wait !== undefined && wait.startedAt !== undefined && wait.timeoutSeconds !== undefined;
  const tick = linear
    ? waitLive(wait) && isActiveTask(task) && task.endedAt === undefined
    : taskTicks(task, horizon);
  const now = useNow(tick);
  const elapsedLit = () => ruleLit(taskElapsedSeconds(task, horizon, taskTicks(task, horizon) ? now : undefined));
  const lit = linear ? waitWindowLit(task, wait, tick ? now : undefined) ?? elapsedLit() : elapsedLit();
  // A task that was already done when the wait began: the wait took no time, and an empty rule reads as broken.
  if (linear && !tick && lit === 0 && !isActiveTask(task)) return null;
  return <RightRule lit={lit} tone={tone} colors={colors} style={grouped ? undefined : LONE_RULE} />;
}
/** Lone cards: the title's line box adds ~2px above the caps, so the rule gets 2px below to balance. */
export const LONE_RULE = { marginTop: 5, marginBottom: 2 };
/** Rules sit right-aligned under the row's number (the chevron and its gap are 16px). */
export function RightRule({ lit, tone, colors, style }: { lit: number; tone: Tone; colors: Colors; style?: object }) {
  return <View style={{ paddingLeft: ROW_INSET, paddingRight: 16, alignItems: "flex-end", ...style }}>
    <TimeRule lit={lit} tone={tone} colors={colors} />
  </View>;
}

export function TaskCommand({ task, theme, layout }: { task: TaskSummary; theme: PluginTheme; layout: Layout }) {
  const { colors } = theme, type = typography(theme, layout.platform);
  const raw = taskCommand(task), parts = raw?.split("\n");
  const command = parts?.[0]?.replace(/\s+/g, " ").trim();
  const title = task.command === undefined ? [task.tool ?? "task", command].filter(Boolean).join(" ") : command ?? task.tool ?? "task";
  const head = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*\S+/.exec(title)?.[0] ?? "";
  const muted = secondaryColor(colors);
  return <View style={{ flexDirection: "row", alignItems: "baseline", minWidth: 0 }}>
    <Text numberOfLines={1} style={{ ...(raw === undefined ? type.commandTitle : type.code), flexShrink: 1, minWidth: 0, color: colors.foreground }}>
      <Text style={headStyle}>{head}</Text><Text style={{ color: muted }}>{title.slice(head.length)}</Text>
    </Text>
    {parts && parts.length > 1 ? <Text style={{ ...type.sm, flexShrink: 0, color: frameColor(colors) }}> +{parts.length - 1} {parts.length === 2 ? "line" : "lines"}</Text> : null}
  </View>;
}
function waitLive(wait: WaitWindow): boolean {
  return wait.live === true && wait.outcome === undefined && wait.waitedSeconds === undefined;
}
/**
 * What the wait itself says: a live countdown, `still running` past the timeout,
 * `stopped · t` when interrupted, the time it took once it returned. Nothing
 * when the window is unknown — callers fall back.
 */
export function WaitStatus({ wait, theme, layout, fallback = null }: { wait: WaitWindow; theme: PluginTheme; layout: Layout; fallback?: ReactNode }) {
  const { colors } = theme;
  const live = waitLive(wait), now = useNow(live);
  const meta = typography(theme, layout.platform).sm, muted = secondaryColor(colors), faint = frameColor(colors);
  if (wait.outcome === "interrupted") return <Text numberOfLines={1} style={{ ...meta, color: muted }}>stopped{wait.waitedSeconds !== undefined ? <Text style={{ color: faint }}> · <Text style={{ color: muted }}>{formatSeconds(wait.waitedSeconds)}</Text></Text> : null}</Text>;
  if (wait.outcome === "timeout") return <Text numberOfLines={1} style={{ ...meta, color: toneColor("run", colors) }}>still running</Text>;
  if (live && wait.startedAt !== undefined && wait.timeoutSeconds !== undefined) {
    const left = Math.max(0, Math.ceil(wait.timeoutSeconds - Math.floor((now - wait.startedAt) / 1000)));
    return <Text numberOfLines={1} style={{ ...meta, color: faint }}><Text style={{ color: muted }}>{formatSeconds(left)}</Text> left</Text>;
  }
  if (!live && wait.waitedSeconds !== undefined) return <Text numberOfLines={1} style={{ ...meta, color: muted }}>{formatSeconds(wait.waitedSeconds)}</Text>;
  return <>{fallback}</>;
}
/** The card heading lists and batch waits share: UI sans, never the command face. */
export function ListTitle({ theme, layout, flex = false, action = "list" }: { theme: PluginTheme; layout: Layout; flex?: boolean; action?: string }) {
  const { colors } = theme;
  return <Text numberOfLines={1} style={{ ...typography(theme, layout.platform).base, ...(flex ? { flex: 1, minWidth: 96 } : {}), color: colors.foreground }}>
    <Text style={{ fontWeight: "600", letterSpacing: -0.1 }}>meantime</Text><Text style={{ color: secondaryColor(colors) }}> {action}</Text>
  </Text>;
}
/**
 * Multi-task waits keep a title line; like the list title it carries no lamp — lamps are for tasks.
 * The wait's one rule lives here, under its status: the rows below are plain task rows.
 */
export function WaitHeader({ theme, layout, title, pendingCount, wait, grouped = false }: { theme: PluginTheme; layout: Layout; title: string; pendingCount?: number; wait: WaitWindow; grouped?: boolean }) {
  const { colors } = theme, { sm: meta } = typography(theme, layout.platform);
  const now = useNow(waitLive(wait)), lit = waitWindowLit({}, wait, now);
  const tone: Tone = wait.outcome === "interrupted" ? "neutral" : wait.outcome === "timeout" || waitLive(wait) ? "run" : "ok";
  return <View style={grouped ? { paddingVertical: 7 } : undefined}>
  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
    <ListTitle theme={theme} layout={layout} action={title} flex />
    {/* Lined up with the row numbers, which sit left of a 16px chevron slot. */}
    {/* One phrase, one separator rhythm: the same " · " as inside `stopped · 0:45`. */}
    <View style={{ flexDirection: "row", alignItems: "baseline", marginRight: 16 }}>
      {pendingCount ? <Text style={{ ...meta, color: secondaryColor(colors) }}>{pendingCount} pending<Text style={{ color: frameColor(colors) }}> · </Text></Text> : null}
      <WaitStatus wait={wait} theme={theme} layout={layout} />
    </View>
  </View>
  {/* A wait that took no time has nothing to measure; an empty rule reads as broken. */}
  {lit !== undefined && (lit > 0 || waitLive(wait)) ? <RightRule lit={lit} tone={tone} colors={colors} style={LONE_RULE} /> : null}
  </View>;
}
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!active) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [active]);
  return now;
}
/** The row number is the task's own elapsed time; `bare` keeps only the result (wait rows measure the wait instead). */
export function Clock({ task, theme, layout, horizon, bare = false }: { task: TaskSummary; theme: PluginTheme; layout: Layout; horizon: TimeHorizon; bare?: boolean }) {
  const { colors } = theme;
  const tone = taskTone(task);
  const tick = !bare && taskTicks(task, horizon);
  const now = useNow(tick), seconds = bare ? undefined : taskElapsedSeconds(task, horizon, tick ? now : undefined);
  const chip = task.exitCode !== undefined && task.exitCode !== 0 ? `exit ${task.exitCode}`
    : ["failed", "cancelled", "cancel_requested", "outcome_unknown"].includes(task.state) ? stateText(task.state) : undefined;
  const label = chip ?? (tone === "ok" ? (seconds === undefined ? "✓" : "") : stateText(task.state));
  const meta = typography(theme, layout.platform).sm;
  return <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
    {label && label !== "✓" ? <Text style={{ ...meta, color: toneColor(tone, colors), ...(tone === "bad" ? { fontWeight: "500" } : {}) }}>{label}</Text>
      : label === "✓" ? <Text style={{ ...meta, color: secondaryColor(colors) }}>{label}</Text> : null}
    {seconds !== undefined ? <Text numberOfLines={1} style={{ ...meta, color: secondaryColor(colors) }}>{formatSeconds(seconds)}</Text> : null}
  </View>;
}
export function StatusRule({ colors, platform = "web" }: { colors: Colors; platform?: "ios" | "android" | "web" }) {
  const dark = isDarkSurface(colors);
  const fade = dark
    ? "linear-gradient(90deg, rgba(220,235,255,0.13) 0%, rgba(220,235,255,0.045) 62%, rgba(220,235,255,0) 100%)"
    : "linear-gradient(90deg, rgba(70,94,126,0.13) 0%, rgba(70,94,126,0.045) 62%, rgba(70,94,126,0) 100%)";
  return <View style={{ height: 0.5, marginTop: 6.5, marginBottom: 6.5, ...(platform === "web" ? { backgroundImage: fade } : { backgroundColor: dividerColor(colors) }) } as never} />;
}
function taskOutput(task: TaskSummary): string { return outputPreview(task.output ?? task.outputTail ?? task.progress ?? "").replace(/^\n+|\s+$/g, ""); }
const TEXT_STYLE = "\uFE0E";
function FormattedOutput({ output, colors, style }: { output: string; colors: Colors; style: TextStyle }) {
  const parts = output.split(/(^(?:[ \t]*)(?:ℹ|✔|✖))/m);
  return <Text selectable style={{ ...style, color: secondaryColor(colors) }}>{parts.map((part, i) => {
    const match = /^([ \t]*)([ℹ✔✖])$/.exec(part);
    return match ? <Text key={i}>{match[1]}<Text style={{ color: match[2] === "✔" ? doneColor(colors) : match[2] === "✖" ? stateColor("failed", colors) : frameColor(colors) }}>{match[2]}{TEXT_STYLE}</Text></Text> : part;
  })}</Text>;
}
/**
 * One task row. `wait` makes it a lone waited task: the wait speaks on the right,
 * its rule measures the wait, and the task's own run time moves into the drawer.
 * `rule={false}` drops the rule for rows under a wait header, which carries the one rule.
 */
export function TaskLine({ task, theme, layout, defaultOpen = false, grouped = false, waitOutcome, horizon = {}, wait, rule = true }: { task: TaskSummary; theme: PluginTheme; layout: Layout; defaultOpen?: boolean; grouped?: boolean; waitOutcome?: WaitOutcome; horizon?: TimeHorizon; wait?: WaitWindow; rule?: boolean }) {
  const { colors } = theme, { sm: meta, code } = typography(theme, layout.platform);
  const effectiveWaitOutcome = isActiveTask(task) ? waitOutcome : undefined;
  const [open, setOpen] = useState(defaultOpen), tone = taskTone(task, effectiveWaitOutcome);
  const rawCommand = taskCommand(task), output = open ? taskOutput(task) : "";
  const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour12: false });
  const ranTicks = open && wait !== undefined && taskTicks(task, horizon), ranNow = useNow(ranTicks);
  const ran = open && wait !== undefined ? taskElapsedSeconds(task, horizon, ranTicks ? ranNow : undefined) : undefined;
  const right = wait === undefined ? <Clock task={task} theme={theme} layout={layout} horizon={horizon} />
    : isActiveTask(task) ? <WaitStatus wait={wait} theme={theme} layout={layout} fallback={<Clock task={task} theme={theme} layout={layout} horizon={horizon} />} />
    : <Clock task={task} theme={theme} layout={layout} horizon={horizon} bare />;
  const footerParts = [task.id, task.createdAt !== undefined && task.endedAt !== undefined ? `${clock(task.createdAt)} → ${clock(task.endedAt)}` : task.createdAt !== undefined ? `started ${clock(task.createdAt)}` : undefined, ran !== undefined ? `ran ${formatSeconds(ran)}` : undefined, task.outputPath, task.recovered ? "recovered" : undefined, task.isError && task.state !== "failed" ? "error reported" : undefined].filter(Boolean);
  return <View>
    {/* Only the header bar toggles — the open drawer keeps text selection and its own scroll free. */}
    <Pressable onPress={() => setOpen(prev => !prev)} hitSlop={hitSlop} accessibilityRole="button" accessibilityLabel={taskStateLabel(task)}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingVertical: grouped ? 6.5 : 0, gap: 8 }}>
        <Pip tone={tone} colors={colors} />
        <View style={{ flex: 1, minWidth: 0 }}><TaskCommand task={task} theme={theme} layout={layout} /></View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {right}
          <Icon name={open ? "ChevronUp" : "ChevronDown"} size={10} color={frameColor(colors)} />
        </View>
      </View>
    </Pressable>
    {rule ? <TaskRule task={task} tone={tone} colors={colors} grouped={grouped} horizon={horizon} wait={wait} /> : null}
    {open ? <View style={{ paddingTop: 6, paddingBottom: grouped ? 6.5 : 0, marginLeft: ROW_INSET }}>
      <ScrollView style={{ maxHeight: layout.compact ? 240 : 360 }} contentContainerStyle={{ gap: 6 }} nestedScrollEnabled>
        {rawCommand !== undefined && (task.args !== undefined || rawCommand.includes("\n") || rawCommand.length > 60) ? <Text selectable style={{ ...code, color: colors.foreground }}>{rawCommand}</Text> : null}
        {output ? <FormattedOutput output={output} colors={colors} style={code} /> : null}
      </ScrollView>
      {task.state === "cancel_requested" ? <Text style={{ ...meta, marginTop: 6, color: toneColor("run", colors) }}>cancel requested; outcome not settled yet</Text> : null}
      <View style={{ marginTop: 5.5, gap: 1.5 }}>
        <Text selectable style={{ ...meta, color: frameColor(colors) }}>{footerParts.filter(p => p !== task.outputPath).join(" · ")}</Text>
        {task.outputPath ? <Text selectable numberOfLines={1} style={{ ...meta, color: frameColor(colors), opacity: 0.85 }}>{task.outputPath}</Text> : null}
      </View>
    </View> : null}
  </View>;
}
/** Wait batches share one panel; each row retains its own result and drawer. */
export function TaskTable({ tasks, theme, layout, waitOutcome, horizon = {}, wait }: { tasks: readonly TaskSummary[]; theme: PluginTheme; layout: Layout; waitOutcome?: WaitOutcome; horizon?: TimeHorizon; wait?: WaitWindow }) {
  const { colors } = theme, grouped = tasks.length > 1;
  // One waited task is one row: the wait speaks on its right. Batches keep a title line.
  const header = grouped && wait !== undefined ? <WaitHeader theme={theme} layout={layout} title="wait" wait={wait} grouped /> : null;
  const rows = tasks.map((task, index) => {
    const row = header !== null ? <TaskLine task={task} theme={theme} layout={layout} grouped waitOutcome={waitOutcome} horizon={horizon} rule={false} />
      : <TaskLine task={task} theme={theme} layout={layout} grouped={grouped} waitOutcome={waitOutcome} horizon={horizon} wait={wait} />;
    return grouped ? <View key={task.id} style={header !== null && index === 0 ? { borderTopWidth: 0.5, borderTopColor: dividerColor(colors) } : undefined}>{row}</View>
      : <TintedCard key={task.id} colors={colors} layout={layout} tone={taskTone(task, isActiveTask(task) ? waitOutcome : undefined)}>{row}</TintedCard>;
  });
  return grouped ? <Card colors={colors} layout={layout} grouped>{header}{rows}</Card> : <>{rows}</>;
}
