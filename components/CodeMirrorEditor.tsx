"use client";

import { useEffect, useRef } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { syntaxHighlighting, defaultHighlightStyle } from "@codemirror/language";
import { oneDark } from "@codemirror/theme-one-dark";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { sql } from "@codemirror/lang-sql";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { markdown } from "@codemirror/lang-markdown";
import { xml } from "@codemirror/lang-xml";
import { rust } from "@codemirror/lang-rust";
import { go } from "@codemirror/lang-go";
import { java } from "@codemirror/lang-java";
import { searchKeymap } from "@codemirror/search";
import { autocompletion, completionKeymap } from "@codemirror/autocomplete";

function getLanguageExtension(lang: string) {
  switch (lang) {
    case "javascript":
    case "typescript":
      return javascript({ typescript: lang === "typescript" });
    case "python":
      return python();
    case "sql":
      return sql();
    case "json":
      return json();
    case "html":
      return html();
    case "css":
    case "scss":
    case "less":
      return css();
    case "markdown":
      return markdown();
    case "xml":
    case "yaml":
    case "toml":
      return xml();
    case "rust":
      return rust();
    case "go":
      return go();
    case "java":
      return java();
    default:
      return null;
  }
}

interface Props {
  initialContent: string;
  language: string;
  isDark: boolean;
  onChange?: (content: string) => void;
  onSave?: () => void;
}

export function CodeMirrorEditor({ initialContent, language, isDark, onChange, onSave }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const langExt = getLanguageExtension(language);

    const saveKeymap = onSave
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

    const view = new EditorView({
      state,
      parent: container,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Only mount once — content updates handled by the key below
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

  return <div ref={containerRef} style={{ height: "100%", overflow: "hidden" }} />;
}
