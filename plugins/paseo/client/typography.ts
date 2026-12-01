import type { PluginTheme } from "@getpaseo/plugin";
import {
  fontWeights,
  typography as sharedTypography,
  type PluginPlatform,
} from "@astrosheep/paseo-ui/theme";

export function typography(theme: PluginTheme, platform: PluginPlatform) {
  const t = sharedTypography(theme, platform);
  const mono = {
    fontFamily: t.mono.fontFamily,
    letterSpacing: t.mono.letterSpacing,
    fontWeight: fontWeights.regular,
  };
  return {
    base: t.base,
    commandTitle: { ...t.base, ...mono },
    sm: { ...t.sm, fontWeight: fontWeights.regular, fontVariant: ["tabular-nums" as const] },
    codeMeta: { ...t.sm, ...mono },
    code: { ...t.code, ...mono },
  };
}
