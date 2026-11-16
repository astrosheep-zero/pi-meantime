import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { MeantimeCardData } from "../shared/tasks.js";
import { isActiveTask, previewTasks, sortTasks, waitWindowOf } from "../shared/tasks.js";
import { Card, TintedCard, taskTone, toneColor } from "./card.js";
import { dividerColor, frameColor, secondaryColor, typeStyle, headStyle } from "./rows.js";
import { LONE_RULE, ListTitle, Pip, RightRule, StatusRule, TaskLine, TaskTable, WaitHeader } from "./task-view.js";
export { ListTitle };
import { ROW_INSET } from "./chrome.js";

type Colors = PluginTheme["colors"];
type Layout = PluginTimelineItemProps["layout"];
export function MeantimeTaskCard({ item, theme, layout }: PluginTimelineItemProps<MeantimeCardData>) {
  const colors = theme.colors, data = item.data;
  if (data.pending) return <TintedCard colors={colors} tone="run" layout={layout}>
    {/* Nothing observed yet: the lone card's shape — lamp row, empty rule under it — so the result lands without a jump. */}
    <View style={{ flexDirection: "row", alignItems: "center", height: 18 }}><Pip tone="run" colors={colors} /></View>
    <RightRule lit={0} tone="run" colors={colors} style={LONE_RULE} />
  </TintedCard>;
  if (data.error !== undefined) return <TintedCard colors={colors} tone="bad" layout={layout}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Pip tone="bad" colors={colors} />
      <Text numberOfLines={1} style={{ ...typeStyle(layout.platform, "title"), flex: 1, minWidth: 0, color: colors.foreground }}>
        <Text style={headStyle}>{(data.call ?? "meantime").split(" ")[0]}</Text><Text style={{ color: secondaryColor(colors) }}>{(data.call ?? "meantime").replace(/^\S+/, "")}</Text>
      </Text>
      <Text style={{ ...typeStyle(layout.platform, "meta"), color: toneColor("bad", colors) }}>failed</Text>
    </View>
    <StatusRule colors={colors} />
    <Text selectable style={{ ...typeStyle(layout.platform, "body"), color: colors.foreground }}>{data.error}</Text>
  </TintedCard>;
  if (data.source === "meantime" && data.action === "wait" && (data.waitAll || data.tasks.length === 0)) {
    const tone = data.waitOutcome === "interrupted" ? "neutral" : "run";
    const wait = waitWindowOf(data) ?? {};
    const horizon = { live: data.live === true, snapshotAt: data.snapshotAt };
    return <TintedCard colors={colors} tone={tone} layout={layout} grouped={data.tasks.length > 0}>
      <WaitHeader colors={colors} layout={layout} title="wait all" pendingCount={data.pendingCount} wait={wait} grouped={data.tasks.length > 0} />
      {data.pendingCount === 0 ? <Text style={{ ...typeStyle(layout.platform, "meta"), marginTop: 6, color: frameColor(colors) }}>no pending tasks</Text> : null}
      {data.tasks.map((task, index) => <View key={task.id} style={index ? undefined : { borderTopWidth: 0.5, borderTopColor: dividerColor(colors) }}>
        <TaskLine task={task} colors={colors} layout={layout} grouped waitOutcome={data.waitOutcome} horizon={horizon} rule={false} />
      </View>)}
    </TintedCard>;
  }
  if (data.source === "meantime" && data.action === "list") return <ListCard data={data} colors={colors} layout={layout} />;
  const tasks = data.source === "handle" ? data.tasks.map(task => task.state === "running" ? { ...task, state: "started" } : task) : data.tasks;
  return <TaskTable tasks={tasks} colors={colors} layout={layout} waitOutcome={data.waitOutcome}
    horizon={{ live: data.live === true, snapshotAt: data.snapshotAt }} wait={data.action === "wait" ? waitWindowOf(data) : undefined} />;
}

/** Lists and the board share a heading, summary, divided rows and drawers. */
export function ListCard({ data, colors, layout, defaultOpen = false, openTask = false, hint }: { data: MeantimeCardData; colors: Colors; layout: Layout; defaultOpen?: boolean; openTask?: boolean; hint?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  if (data.tasks.length === 0) return <Card colors={colors} layout={layout}>
    <ListTitle colors={colors} layout={layout} />
    <Text style={{ ...typeStyle(layout.platform, "meta"), marginTop: 6, color: frameColor(colors) }}>no tasks</Text>
  </Card>;
  const horizon = { live: data.live === true, snapshotAt: data.snapshotAt };
  const activeCount = data.tasks.filter(isActiveTask).length;
  const shown = open ? sortTasks(data.tasks) : previewTasks(data.tasks);
  const more = (data.remainingCount ?? 0) + data.tasks.length - shown.length;
  const hidden = data.tasks.filter(task => !shown.some(visible => visible.id === task.id));
  const allCompleted = hidden.length > 0 && hidden.every(task => taskTone(task) === "ok");
  const divider = { borderTopWidth: 0.5, borderTopColor: dividerColor(colors) };
  const footer = { ...typeStyle(layout.platform, "meta"), fontSize: 11, paddingTop: 5, paddingBottom: 6, marginLeft: ROW_INSET, color: frameColor(colors) };
  return <Card colors={colors} layout={layout} grouped>
    <Pressable onPress={() => setOpen(prev => !prev)} accessibilityRole="button" accessibilityLabel="meantime list" style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 7 }}>
      <ListTitle colors={colors} layout={layout} flex />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
        {/* Same " · " rhythm as the wait headers. */}
        <Text numberOfLines={1} style={{ ...typeStyle(layout.platform, "meta"), color: secondaryColor(colors) }}>
          <Text style={{ color: toneColor("run", colors), fontWeight: "500" }}>{activeCount} active</Text>
          <Text style={{ color: frameColor(colors) }}> · </Text>{data.total ?? data.tasks.length + (data.remainingCount ?? 0)} total
        </Text>
        <Icon name={open ? "ChevronUp" : "ChevronDown"} size={10} color={frameColor(colors)} />
      </View>
    </Pressable>
    {shown.map((task, index) => <View key={task.id}>
      {index ? null : <View style={divider} />}
      <TaskLine task={task} colors={colors} layout={layout} grouped defaultOpen={openTask} horizon={horizon} />
    </View>)}
    {more > 0 ? <Text style={footer}>+{more} {allCompleted && !(data.remainingCount ?? 0) ? "settled" : "more"}</Text> : null}
    {open && hint && data.tasks.some(isActiveTask) ? <Text style={footer}>{hint}</Text> : null}
  </Card>;
}
