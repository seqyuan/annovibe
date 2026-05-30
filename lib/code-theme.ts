import type { CSSProperties } from "react";
import {
  oneDark,
  vs,
  vscDarkPlus,
} from "react-syntax-highlighter/dist/cjs/styles/prism";

type SyntaxStyle = Record<string, CSSProperties>;

export interface CodeThemePair {
  light: SyntaxStyle;
  dark: SyntaxStyle;
}

const DEFAULT_CODE_THEME: CodeThemePair = {
  light: vs,
  dark: vscDarkPlus,
};

const COMPACT_CODE_THEME: CodeThemePair = {
  light: vs,
  dark: oneDark,
};

export function getCodeTheme(variant: "default" | "compact" = "default"): CodeThemePair {
  return variant === "compact" ? COMPACT_CODE_THEME : DEFAULT_CODE_THEME;
}

export function resolveCodeTheme(isDark: boolean, variant: "default" | "compact" = "default"): SyntaxStyle {
  const theme = getCodeTheme(variant);
  return isDark ? theme.dark : theme.light;
}
