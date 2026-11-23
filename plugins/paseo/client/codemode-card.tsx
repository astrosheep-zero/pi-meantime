import { highlightCode, tagHighlighter, tags } from "@lezer/highlight";
import { parser } from "@lezer/javascript";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { copyText, Icon, useToast } from "@getpaseo/plugin/client/react-native";
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View, type TextStyle } from "react-native";
import { codemodeErrorSummary, type CodemodeCardData } from "../shared/codemode.js";
import { formatCodemodeSource } from "./codemode-source.js";
import { doneColor, frameColor, isDarkSurface, readableColor, secondaryColor } from "./rows.js";
import { typography } from "./typography.js";

const jsHighlighter = tagHighlighter([
  { tag: [tags.keyword, tags.definitionKeyword, tags.controlKeyword], class: "keyword" },
  { tag: [tags.string, tags.regexp, tags.special(tags.string)], class: "string" },
  { tag: [tags.number, tags.bool, tags.null, tags.function(tags.variableName), tags.function(tags.propertyName)], class: "value" },
  { tag: [tags.comment, tags.punctuation, tags.operator], class: "muted" },
]);
const STATUS = { running: "running", completed: "", failed: "failed", canceled: "canceled", background: "background" };
const ROW = { alignItems: "center", flexDirection: "row" } as const;

/** Highlighted source split into lines, so each line can wrap on its own. */
function tokenize(code: string) {
  const lines: { text: string; token?: string }[][] = [[]];
  highlightCode(code, parser.parse(code), jsHighlighter,
    (text, token) => lines.at(-1)!.push({ text, token }), () => lines.push([]));
  return lines;
}

/**
 * A CodeMode call: one quiet header line, the source, and the output it produced.
 * No panel of its own — it sits in the timeline the way a tool row does.
 */
export function CodemodeCard({ item, theme, layout }: PluginTimelineItemProps<CodemodeCardData>) {
  const { colors } = theme;
  const { code, status, output, error, taskId } = item.data;
  const { compact, platform } = layout;
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const lines = useMemo(() => tokenize(formatCodemodeSource(code, compact)), [code, compact]);
  const tools = useMemo(() => [...new Set(Array.from(code.matchAll(/tools\.(\w+)\(/g), match => match[1]))].join(" · "), [code]);
  const dark = isDarkSurface(colors);
  const ink: Record<string, string> = {
    keyword: readableColor(dark ? "#d3abfa" : "#7345a4", colors),
    string: readableColor(dark ? "#b6d7a4" : "#40733b", colors),
    value: readableColor(dark ? "#a1c3f4" : "#2457a3", colors),
    muted: secondaryColor(colors),
  };
  const muted = secondaryColor(colors), frame = frameColor(colors);
  const danger = readableColor(colors.statusDanger, colors);
  const tone = { running: colors.accent, completed: doneColor(colors), failed: danger, canceled: muted, background: muted }[status];
  const { sm: meta, code: codeStyle } = typography(theme, platform);
  const details = error && output && error !== output ? `${error}\n\n${output}` : error || output;
  const outputLines = details?.trimEnd().split("\n") ?? [];
  const summary = status === "failed" ? codemodeErrorSummary(details ?? "") : outputLines.find(line => line.trim()) ?? "";
  const more = outputLines.length - 1;
  const rule = { borderTopWidth: 0.5, borderTopColor: dark ? "rgba(255,255,255,0.06)" : "rgba(40,60,90,0.09)" };

  return <View style={{ gap: 5, paddingVertical: 2 }}>
    <View style={{ ...ROW, gap: 7 }}>
      <Text style={{ ...meta, letterSpacing: 0.5, color: muted, fontSize: meta.fontSize - 0.5 }}>CODE</Text>
      <Text numberOfLines={1} style={{ ...codeStyle, color: colors.foreground, flex: 1, minWidth: 0 }}>{tools}</Text>
      {STATUS[status] ? <Text numberOfLines={1} style={{ ...meta, color: tone, flexShrink: 1 }}>
        {STATUS[status]}{status === "background" && taskId ? <Text selectable style={{ color: frame }}> · {taskId}</Text> : null}
      </Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={copied ? "JavaScript copied" : "Copy JavaScript"}
        onPress={() => void copyText(code).then(() => setCopied(true), () => toast.error("Couldn't copy code"))}
        style={({ pressed }) => ({ alignItems: "center", justifyContent: "center",
          width: 22, height: compact ? 30 : 18, marginRight: -4, opacity: pressed ? 0.5 : 1 })}>
        <Icon name={copied ? "Check" : "Copy"} size={11} color={copied ? doneColor(colors) : frame} />
      </Pressable>
    </View>
    {/* One value step below the timeline, no border: the code is the only thing that needs a ground. */}
    <View style={{ borderRadius: 5, overflow: "hidden", backgroundColor: dark ? colors.surface1 : colors.surface2 }}>
      <ScrollView style={{ maxHeight: compact ? 200 : 280 }} nestedScrollEnabled>
        {compact ? source(lines, ink, codeStyle, colors.foreground) : <ScrollView horizontal nestedScrollEnabled>
          {source(lines, ink, codeStyle, colors.foreground)}
        </ScrollView>}
      </ScrollView>
      {status !== "running" && details ? <>
        <Pressable accessibilityRole="button" accessibilityLabel={summary || "Output"} aria-expanded={open}
          onPress={() => setOpen(value => !value)} style={({ pressed }) => ({ ...rule, ...ROW, gap: 7,
            paddingHorizontal: 9, minHeight: compact ? 30 : 24, opacity: pressed ? 0.6 : 1 })}>
          <Text style={{ ...codeStyle, color: status === "failed" ? danger : frame }}>{status === "failed" ? "✕" : "↳"}</Text>
          <Text numberOfLines={1} style={{ ...codeStyle, color: status === "failed" ? danger : muted, flex: 1, minWidth: 0 }}>
            {summary || "No output"}
          </Text>
          {more > 0 && <Text style={{ ...meta, color: frame }}>+{more}</Text>}
          <Icon name={open ? "ChevronDown" : "ChevronRight"} size={11} color={frame} />
        </Pressable>
        {open ? <ScrollView style={rule} contentContainerStyle={{ paddingHorizontal: 9, paddingVertical: 7 }} nestedScrollEnabled>
          <Text selectable style={{ ...codeStyle, color: muted }}>{details}</Text>
        </ScrollView> : null}
      </> : null}
    </View>
  </View>;
}

function source(lines: { text: string; token?: string }[][], ink: Record<string, string>, codeStyle: TextStyle, color: string) {
  return <View style={{ paddingVertical: 7, paddingHorizontal: 9, gap: 0 }}>
    {lines.map((line, n) => <Text key={n} selectable style={{ ...codeStyle, color }}>
      {line.length ? line.map(({ text, token }, i) => token ? <Text key={i} style={{ color: ink[token] }}>{text}</Text> : text) : " "}
    </Text>)}
  </View>;
}
