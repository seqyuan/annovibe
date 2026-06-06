import type { BundledLanguage } from "shiki";
import type { CodeHighlighterPlugin, HighlightOptions, HighlightResult, ThemeInput } from "@streamdown/code";
import { SHIKI_DARK_THEME, SHIKI_LIGHT_THEME, highlightCode } from "@/lib/shiki-highlighter";

const SUPPORTED_LANGUAGES = new Set<BundledLanguage>();
const SUPPORTED_LANGUAGE_ALIASES = new Map<string, BundledLanguage>();
let shikiModulePromise: Promise<typeof import("shiki")> | null = null;

function getShikiModule(): Promise<typeof import("shiki")> {
  if (!shikiModulePromise) {
    shikiModulePromise = import("shiki").then((mod) => {
      if (SUPPORTED_LANGUAGES.size === 0) {
        for (const key of Object.keys(mod.bundledLanguages ?? {})) {
          SUPPORTED_LANGUAGES.add(key.toLowerCase() as BundledLanguage);
        }
        for (const info of mod.bundledLanguagesInfo ?? []) {
          const canonical = info.id.toLowerCase() as BundledLanguage;
          for (const alias of info.aliases ?? []) {
            SUPPORTED_LANGUAGE_ALIASES.set(alias.toLowerCase(), canonical);
          }
        }
      }
      return mod;
    });
  }
  return shikiModulePromise;
}

function normalizePluginLanguage(language: string): BundledLanguage | null {
  const normalized = language.trim().toLowerCase();
  if (!normalized) return null;
  if (SUPPORTED_LANGUAGES.has(normalized as BundledLanguage)) return normalized as BundledLanguage;
  return SUPPORTED_LANGUAGE_ALIASES.get(normalized) ?? null;
}

export function createSharedShikiPlugin(
  isDark: boolean,
  themes: [ThemeInput, ThemeInput] = [SHIKI_LIGHT_THEME, SHIKI_DARK_THEME],
): CodeHighlighterPlugin {
  void getShikiModule();

  return {
    name: "shiki",
    type: "code-highlighter",
    getSupportedLanguages: () => [...SUPPORTED_LANGUAGES],
    getThemes: () => themes,
    supportsLanguage(language: BundledLanguage) {
      if (SUPPORTED_LANGUAGES.size === 0) return true;
      return normalizePluginLanguage(language) !== null;
    },
    highlight(options: HighlightOptions, callback?: (result: HighlightResult) => void): HighlightResult | null {
      const language = options.language;
      const cached = highlightCode(options.code, language, isDark, (result) => {
        callback?.({
          tokens: result.tokens,
          bg: result.bg,
          fg: result.fg,
        });
      });

      if (!cached) {
        void getShikiModule();
        return null;
      }

      return {
        tokens: cached.tokens,
        bg: cached.bg,
        fg: cached.fg,
      };
    },
  };
}
