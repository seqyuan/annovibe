"use client";

import React from "react";

interface Props {
  /** Entry id or row key: a change means a different message, so an old failure is stale. */
  resetKey: string;
  /** Role label shown in the fallback ("assistant" / "user" / …). */
  role?: string;
  sessionId?: string | null;
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
  message: string | null;
  /** Bumped by the retry button to remount the subtree with fresh hook state. */
  attempt: number;
}

/**
 * Per-message render boundary.
 *
 * The route boundary (`app/error.tsx`) is the last resort. Before this existed a
 * throw inside one message row replaced the whole app shell with "页面出错了",
 * and `reset()` re-threw immediately because the offending message was still in
 * `state.messages` — the user had to refresh, and a mid-run refresh could rebuild
 * the same bad state from a head-truncated SSE replay.
 *
 * One bad row must cost one row: the fallback is a collapsed strip plus a retry
 * that remounts the subtree (new hooks), so a transient cause can recover without
 * a page reload.
 */
export class MessageErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false, message: null, attempt: 0 };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: unknown, errorInfo: React.ErrorInfo) {
    // Keep the entry id in the log: without it a crash report cannot be tied back
    // to a row in the session file.
    console.error("[annovibe] message render failed", {
      role: this.props.role,
      entryId: this.props.resetKey,
      sessionId: this.props.sessionId,
      error,
      componentStack: errorInfo.componentStack,
    });
  }

  componentDidUpdate(prevProps: Props) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: null });
    }
  }

  private retry = () => {
    this.setState((prev) => ({ hasError: false, message: null, attempt: prev.attempt + 1 }));
  };

  render() {
    if (!this.state.hasError) {
      // `attempt` in the key remounts the subtree, which is the only way to clear
      // hook state that produced the throw in the first place.
      return <React.Fragment key={this.state.attempt}>{this.props.children}</React.Fragment>;
    }

    return (
      <div
        role="alert"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          margin: "6px 0",
          padding: "6px 10px",
          border: "1px solid rgba(248,113,113,0.35)",
          background: "rgba(248,113,113,0.07)",
          borderRadius: 6,
          fontSize: 12,
          lineHeight: 1.5,
          color: "rgba(248,113,113,0.95)",
        }}
      >
        <span style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>
          此消息渲染失败{this.props.role ? `（${this.props.role}）` : ""}
          {this.state.message && (
            <span
              title={this.state.message}
              style={{
                marginLeft: 6,
                color: "var(--text-dim)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                display: "inline-block",
                maxWidth: "60ch",
                verticalAlign: "bottom",
              }}
            >
              {this.state.message}
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={this.retry}
          style={{
            flexShrink: 0,
            padding: "2px 8px",
            fontSize: 11.5,
            color: "var(--text-muted)",
            background: "none",
            border: "1px solid var(--border)",
            borderRadius: 5,
            cursor: "pointer",
          }}
        >
          重试
        </button>
      </div>
    );
  }
}
