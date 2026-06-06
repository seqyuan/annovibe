import type { BundledLanguage, BundledTheme, HighlighterGeneric, ThemedToken } from "shiki";
import { LRUMap } from "./lru-map";

// ── Theme config ──────────────────────────────────────────────────────
export const SHIKI_LIGHT_THEME: BundledTheme = "github-light";
export const SHIKI_DARK_THEME: BundledTheme = "github-dark";

// ── Types ─────────────────────────────────────────────────────────────
export interface TokenizedCode {
  tokens: ThemedToken[][];
  bg: string;
  fg: string;
}

interface TokenizeCallbackResult {
  tokens: ThemedToken[][];
  bg?: string;
  fg?: string;
}

export interface TokenFontStyle {
  fontStyle?: "italic";
  fontWeight?: 700;
  textDecorationLine?: "underline";
}

// ── State ─────────────────────────────────────────────────────────────
const highlighterCache = new LRUMap<string, Promise<HighlighterGeneric<BundledLanguage, BundledTheme>>>(10);
const tokensCache = new LRUMap<string, TokenizedCode>(200);
const bundledLanguageIds = new Set<string>();
const languageAliases = new Map<string, BundledLanguage>();
let shikiModulePromise: Promise<typeof import("shiki")> | null = null;

// Shiki font-style bit flags
const FONT_ITALIC = 1;
const FONT_BOLD = 2;
const FONT_UNDERLINE = 4;

// ── Helpers ───────────────────────────────────────────────────────────
function getTokensCacheKey(
  code: string,
  language: string,
  theme: BundledTheme,
): string {
  const start = code.slice(0, 100);
  const end = code.length > 100 ? code.slice(-100) : "";
  return `${language}:${theme}:${code.length}:${start}:${end}`;
}

/** Convert Shiki bit flags to discrete CSS text styles. */
export function mapFontStyle(flags: number | undefined): TokenFontStyle {
  if (flags === undefined || flags === 0) return {};
  return {
    fontStyle: flags & FONT_ITALIC ? "italic" : undefined,
    fontWeight: flags & FONT_BOLD ? 700 : undefined,
    textDecorationLine: flags & FONT_UNDERLINE ? "underline" : undefined,
  };
}

function normalizeLanguage(language: string): BundledLanguage | null {
  const normalized = language.trim().toLowerCase();
  if (!normalized) return null;
  if (bundledLanguageIds.has(normalized)) return normalized as BundledLanguage;
  return languageAliases.get(normalized) ?? null;
}

function getShikiModule(): Promise<typeof import("shiki")> {
  if (!shikiModulePromise) {
    shikiModulePromise = import("shiki").then((mod) => {
      if (bundledLanguageIds.size === 0) {
        for (const key of Object.keys(mod.bundledLanguages ?? {})) {
          bundledLanguageIds.add(key.toLowerCase());
        }
        for (const info of mod.bundledLanguagesInfo ?? []) {
          const canonical = info.id.toLowerCase() as BundledLanguage;
          for (const alias of info.aliases ?? []) {
            languageAliases.set(alias.toLowerCase(), canonical);
          }
        }
      }
      return mod;
    });
  }
  return shikiModulePromise;
}

async function getHighlighter(
  language: BundledLanguage,
  light: BundledTheme = SHIKI_LIGHT_THEME,
  dark: BundledTheme = SHIKI_DARK_THEME,
): Promise<HighlighterGeneric<BundledLanguage, BundledTheme>> {
  const cacheKey = `${language}:${light}:${dark}`;
  const cached = highlighterCache.get(cacheKey);
  if (cached) return cached;

  const promise = getShikiModule()
    .then(({ createHighlighter }) => createHighlighter({ langs: [language], themes: [light, dark] }))
    .catch((error) => {
      highlighterCache.delete(cacheKey);
      throw error;
    });

  highlighterCache.set(cacheKey, promise);
  return promise;
}

/**
 * Synchronous check: returns cached TokenizedCode or triggers async
 * highlighting. Calls `onDone` when the async result is ready.
 *
 * Returns `null` when the token isn't cached (caller should display
 * raw/plain text in the meantime).
 */
export function highlightCode(
  code: string,
  language: string,
  isDark: boolean,
  onDone: (result: TokenizedCode) => void,
): TokenizedCode | null {
  const cached = getCachedHighlight(code, language, isDark);
  if (cached) return cached;

  const light = SHIKI_LIGHT_THEME;
  const dark = SHIKI_DARK_THEME;
  const theme = isDark ? dark : light;
  const requestedLanguage = language.trim().toLowerCase();
  if (!requestedLanguage) return null;
  const cacheKey = getTokensCacheKey(code, requestedLanguage, theme);

  // Fire-and-forget async highlight
  void getShikiModule()
    .then(() => {
      const lang = normalizeLanguage(language);
      if (!lang) return null;
      return getHighlighter(lang, light, dark).then((highlighter) => {
      const result = highlighter.codeToTokens(code, { lang, theme }) as TokenizeCallbackResult;
      const tokenized: TokenizedCode = {
        bg: result.bg ?? "transparent",
        fg: result.fg ?? "inherit",
        tokens: result.tokens,
      };
      tokensCache.set(cacheKey, tokenized);
      onDone(tokenized);
        return tokenized;
      });
    })
    .catch((err) => {
      console.warn("[Shiki] highlight failed:", err);
    });

  return null;
}

export function getCachedHighlight(
  code: string,
  language: string,
  isDark: boolean,
): TokenizedCode | null {
  const requestedLanguage = language.trim().toLowerCase();
  if (!requestedLanguage) return null;
  const theme = isDark ? SHIKI_DARK_THEME : SHIKI_LIGHT_THEME;
  const cacheKey = getTokensCacheKey(code, requestedLanguage, theme);
  return tokensCache.get(cacheKey) ?? null;
}

/** Build a plain-text TokenizedCode for initial display. */
export function createRawTokens(code: string): TokenizedCode {
  return {
    bg: "transparent",
    fg: "inherit",
    tokens: code.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").map((line) =>
      line === "" ? [] : [{ color: "inherit", content: line } as ThemedToken],
    ),
  };
}
