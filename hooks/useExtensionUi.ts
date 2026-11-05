"use client";

/**
 * Extension UI bridge state: statuses, widgets, dialogs and transient notices.
 *
 * Extracted from useAgentSession (which owns session/streaming concerns) so the
 * bridge can be reasoned about on its own: one `handleEvent()` for the SSE
 * side, one `applyFromState()` for `get_state`/reconcile snapshots, and the
 * responses sent back through `extension_ui_response`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import type {
  ExtensionDialogRequest,
  ExtensionNotice,
  ExtensionNotifyType,
  ExtensionStatusItem,
  ExtensionWidgetItem,
} from "@/lib/types";
import { sendAgentCommand } from "@/lib/agent-client";
import { classifyExtensionWidgets } from "@/lib/subagent-widget";

export interface ExtensionUiEvent {
  type: string;
  [key: string]: unknown;
}

export interface ExtensionUiStateSnapshot {
  extensionStatuses?: ExtensionStatusItem[];
  extensionWidgets?: ExtensionWidgetItem[];
}

interface ChatInputHandleLike {
  setText?: (text: string) => void;
}

export interface UseExtensionUiOptions {
  chatInputRef?: RefObject<ChatInputHandleLike | null>;
  /** Resolve the current session id at call time (may change after fork). */
  sessionIdRef: RefObject<string | null>;
  onError: (message: string) => void;
  /** How long a notify/error stays on screen. */
  noticeTtlMs?: number;
}

const NOTICE_TTL_MS = 8000;
const MAX_NOTICES = 4;

function noticeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function useExtensionUi({
  chatInputRef,
  sessionIdRef,
  onError,
  noticeTtlMs = NOTICE_TTL_MS,
}: UseExtensionUiOptions) {
  const [statuses, setStatuses] = useState<ExtensionStatusItem[]>([]);
  const [rawWidgets, setRawWidgets] = useState<ExtensionWidgetItem[]>([]);
  const [dialog, setDialog] = useState<ExtensionDialogRequest | null>(null);
  const [notices, setNotices] = useState<ExtensionNotice[]>([]);

  // `setWidget` is a display channel, but RPC hosts also receive protocol
  // payloads through it (`PI_SUBAGENT_ASYNC_JSON:` from pi-subagents). Classify
  // once here so neither entry point (streamed `setWidget` / `applyFromState`)
  // can leak a machine payload into the renderer, and so the parsed snapshot is
  // available to the subagent panel.
  const { humanWidgets, snapshot: subagentSnapshot } = useMemo(
    () => classifyExtensionWidgets(rawWidgets),
    [rawWidgets],
  );

  const timersRef = useRef(new Set<ReturnType<typeof setTimeout>>());

  const clearTimers = useCallback(() => {
    for (const timer of timersRef.current) clearTimeout(timer);
    timersRef.current.clear();
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const pushNotice = useCallback((message: string, type: ExtensionNotifyType) => {
    const notice: ExtensionNotice = { id: noticeId(), message, type };
    setNotices((prev) => [...prev, notice].slice(-MAX_NOTICES));
    const timer = setTimeout(() => {
      timersRef.current.delete(timer);
      setNotices((prev) => prev.filter((item) => item.id !== notice.id));
    }, noticeTtlMs);
    timersRef.current.add(timer);
  }, [noticeTtlMs]);

  /** Apply a `get_state` / reconcile snapshot. */
  const applyFromState = useCallback((state: ExtensionUiStateSnapshot | null | undefined) => {
    if (!state) return;
    if (Array.isArray(state.extensionStatuses)) setStatuses(state.extensionStatuses);
    if (Array.isArray(state.extensionWidgets)) setRawWidgets(state.extensionWidgets);
  }, []);

  /**
   * Handle one streamed event. Returns true when the event belonged to the
   * extension bridge, so the caller can stop dispatching.
   */
  const handleEvent = useCallback((event: ExtensionUiEvent): boolean => {
    if (event.type === "extension_error") {
      pushNotice(
        typeof event.error === "string" ? event.error : "Extension command failed",
        "error",
      );
      return true;
    }
    if (event.type !== "extension_ui_request") return false;

    const method = typeof event.method === "string" ? event.method : "";

    if (method === "select" || method === "confirm" || method === "input" || method === "editor") {
      setDialog({
        id: String(event.id ?? ""),
        method,
        title: typeof event.title === "string" ? event.title : "",
        ...(Array.isArray(event.options) ? { options: event.options as string[] } : {}),
        ...(typeof event.message === "string" ? { message: event.message } : {}),
        ...(typeof event.placeholder === "string" ? { placeholder: event.placeholder } : {}),
        ...(typeof event.prefill === "string" ? { prefill: event.prefill } : {}),
      });
      return true;
    }

    if (method === "notify") {
      const type: ExtensionNotifyType = event.notifyType === "warning" || event.notifyType === "error"
        ? event.notifyType
        : "info";
      pushNotice(String(event.message ?? ""), type);
      return true;
    }

    if (method === "setStatus") {
      const key = String(event.statusKey ?? "");
      if (!key) return true;
      const text = typeof event.statusText === "string" ? event.statusText : null;
      setStatuses((prev) => {
        const rest = prev.filter((item) => item.key !== key);
        return text ? [...rest, { key, text }] : rest;
      });
      return true;
    }

    if (method === "setWidget") {
      const key = String(event.widgetKey ?? "");
      if (!key) return true;
      const lines = Array.isArray(event.widgetLines)
        ? (event.widgetLines as unknown[]).filter((line): line is string => typeof line === "string")
        : null;
      setRawWidgets((prev) => {
        const rest = prev.filter((item) => item.key !== key);
        return lines && lines.length > 0
          ? [...rest, { key, lines, placement: typeof event.widgetPlacement === "string" ? event.widgetPlacement : "aboveEditor" }]
          : rest;
      });
      return true;
    }

    if (method === "dismiss") {
      setDialog((current) => (current?.id === event.id ? null : current));
      return true;
    }

    if (method === "set_editor_text" && typeof event.text === "string") {
      chatInputRef?.current?.setText?.(event.text);
      return true;
    }

    if (method === "setTitle" && typeof event.title === "string") {
      document.title = event.title;
    }
    return true;
  }, [chatInputRef, pushNotice]);

  const respond = useCallback(async (
    id: string,
    response: { value?: string } | { confirmed: boolean } | { cancelled: true },
  ) => {
    const sessionId = sessionIdRef.current;
    setDialog((current) => (current?.id === id ? null : current));
    if (!sessionId) return;
    try {
      await sendAgentCommand(sessionId, { type: "extension_ui_response", id, ...response });
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }, [onError, sessionIdRef]);

  const dismissNotice = useCallback((id: string) => {
    setNotices((prev) => prev.filter((item) => item.id !== id));
  }, []);

  /** Clear transient UI when switching sessions. */
  const reset = useCallback(() => {
    clearTimers();
    setStatuses([]);
    setRawWidgets([]);
    setDialog(null);
    setNotices([]);
  }, [clearTimers]);

  return {
    statuses,
    /** Display-safe widgets only — a protocol payload never reaches the renderer. */
    widgets: humanWidgets,
    subagentSnapshot,
    dialog,
    notices,
    applyFromState,
    handleEvent,
    respond,
    dismissNotice,
    reset,
  };
}
