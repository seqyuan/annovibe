"use client";

import { useEffect, useRef } from "react";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { syntaxHighlighting, defaultHighlightStyle } from "@codemirror/language";
import { oneDark } from "@codemirror/theme-one-dark";
import { searchKeymap } from "@codemirror/search";
import { autocompletion, completionKeymap } from "@codemirror/autocomplete";

// ── Dynamic language extension loader ──

type LangLoader = () => Promise<Extension>;

const langLoaders: Record<string, LangLoader> = {
  javascript: () => import("@codemirror/lang-javascript").then((m) => m.javascript()),
  typescript: () => import("@codemirror/lang-javascript").then((m) => m.javascript({ typescript: true })),
  python: () => import("@codemirror/lang-python").then((m) => m.python()),
  sql: () => import("@codemirror/lang-sql").then((m) => m.sql()),
  json: () => import("@codemirror/lang-json").then((m) => m.json()),
  html: () => import("@codemirror/lang-html").then((m) => m.html()),
  css: () => import("@codemirror/lang-css").then((m) => m.css()),
  scss: () => import("@codemirror/lang-css").then((m) => m.css()),
  less: () => import("@codemirror/lang-css").then((m) => m.css()),
  markdown: () => import("@codemirror/lang-markdown").then((m) => m.markdown()),
  xml: () => import("@codemirror/lang-xml").then((m) => m.xml()),
  yaml: () => import("@codemirror/lang-xml").then((m) => m.xml()),
  toml: () => import("@codemirror/lang-xml").then((m) => m.xml()),
  rust: () => import("@codemirror/lang-rust").then((m) => m.rust()),
  go: () => import("@codemirror/lang-go").then((m) => m.go()),
  java: () => import("@codemirror/lang-java").then((m) => m.java()),
};

const loaderCache = new Map<string, Extension>();

async function loadLanguageExtension(lang: string): Promise<Extension | null> {
  const loader = langLoaders[lang];
  if (!loader) return null;

  const cached = loaderCache.get(lang);
  if (cached) return cached;

  const ext = await loader();
  loaderCache.set(lang, ext);
  return ext;
}

// ── Component ──

interface Props {
  initialContent: string;
  language: string;
  isDark: boolean;
  onChange?: (content: string) => void;
  onSave?: () => void;
  scrollToLine?: number | null;
}

export function CodeMirrorEditor({ initialContent, language, isDark, onChange, onSave, scrollToLine }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    const oldView = viewRef.current;

    // Destroy old view immediately (unmount phase or language change)
    if (oldView) {
      oldView.destroy();
      viewRef.current = null;
    }

    void (async () => {
      const langExt = await loadLanguageExtension(language);
      if (cancelled || !container) return;

      const saveKeymap = onSaveRef.current
        ? keymap.of([{ key: "Mod-s", run: () => { onSaveRef.current?.(); return true; }, preventDefault: true }])
        : [];

      const state = EditorState.create({
        doc: initialContent,
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          history(),
          syntaxHighlighting(defaultHighlightStyle),
          keymap.of([...defaultKeymap, ...historyKeymap, ...completionKeymap, ...searchKeymap]),
          saveKeymap,
          autocompletion(),
          ...(isDark ? [oneDark] : []),
          ...(langExt ? [langExt] : []),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              onChangeRef.current?.(update.state.doc.toString());
            }
          }),
          EditorView.theme({
            "&": { height: "100%", fontSize: "13px" },
            ".cm-scroller": { overflow: "auto", fontFamily: "var(--font-mono)" },
            ".cm-content": { padding: "8px 0" },
            ".cm-gutters": { borderRight: "1px solid var(--border)", background: "var(--bg)", color: "var(--text-dim)" },
            "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": { background: isDark ? "#3a3d4e" : "#b4d5fe" },
          }),
        ],
      });

      if (cancelled || !container) return;

      // Destroy again in case another effect started while we were awaiting
      if (viewRef.current) {
        viewRef.current.destroy();
      }

      const view = new EditorView({
        state,
        parent: container,
      });
      viewRef.current = view;
    })();

    return () => {
      cancelled = true;
      viewRef.current?.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, isDark]);

  // Update content when initialContent changes (external file change)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentContent = view.state.doc.toString();
    if (currentContent !== initialContent) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: initialContent },
      });
    }
  }, [initialContent]);

  // Scroll to a specific line when scrollToLine changes
  useEffect(() => {
    const view = viewRef.current;
    if (!view || scrollToLine == null || scrollToLine < 1) return;
    const line = view.state.doc.line(Math.min(scrollToLine, view.state.doc.lines));
    view.dispatch({
      effects: EditorView.scrollIntoView(line.from, { y: "center" }),
    });
  }, [scrollToLine]);

  return <div ref={containerRef} style={{ height: "100%", overflow: "hidden" }} />;
}
