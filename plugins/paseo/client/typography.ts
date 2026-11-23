import type { PluginTheme } from "@getpaseo/plugin";

type ThemeTypography = {
  fontSize?: Partial<Record<"sm" | "base" | "code", number>>;
  fontFamily?: Partial<Record<"ui" | "mono", string>>;
};

const MONO = { ios: "Menlo", android: "monospace", web: '"SF Mono", SFMono-Regular, Menlo, ui-monospace, Consolas, monospace' };
const lineHeight = (size: number, ratio: number) => Math.round(size * ratio * 2) / 2;

export function typography(theme: PluginTheme, platform: keyof typeof MONO) {
  // The host can supply these roles before the SDK exposes them (#6600).
  const { fontSize, fontFamily } = (theme as PluginTheme & { typography?: ThemeTypography }).typography ?? {};
  const ui = fontFamily?.ui ?? (platform === "web" ? '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif' : undefined);
  const text = (size: number) => ({ fontSize: size, lineHeight: lineHeight(size, 1.5), fontFamily: ui });
  const base = text(fontSize?.base ?? 13), sm = text(fontSize?.sm ?? 11.5);
  const size = fontSize?.code ?? 13;
  const mono = { fontFamily: fontFamily?.mono ?? MONO[platform], letterSpacing: -0.15, fontWeight: "400" as const };
  return {
    base, commandTitle: { ...base, ...mono },
    sm: { ...sm, fontWeight: "400" as const, fontVariant: ["tabular-nums" as const] },
    codeMeta: { ...sm, ...mono },
    code: { ...mono, fontSize: size, lineHeight: lineHeight(size, 1.4) },
  };
}
