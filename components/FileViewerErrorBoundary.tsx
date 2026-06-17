"use client";

import React from "react";
import { FileViewerEmptyState, FileViewerRoot } from "@/components/FileViewerParts";

interface Props {
  filePath: string;
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
  message: string | null;
}

export class FileViewerErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false, message: null };

  static getDerivedStateFromError(error: unknown): State {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: unknown, errorInfo: React.ErrorInfo) {
    console.error("File viewer crashed", {
      filePath: this.props.filePath,
      error,
      componentStack: errorInfo.componentStack,
    });
  }

  componentDidUpdate(prevProps: Props) {
    if (prevProps.filePath !== this.props.filePath && this.state.hasError) {
      this.setState({ hasError: false, message: null });
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <FileViewerRoot style={{ background: "var(--bg)" }}>
        <FileViewerEmptyState tone="error">
          <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "center", textAlign: "center" }}>
            <div>Preview crashed for this file.</div>
            <div style={{ fontSize: 12, color: "var(--text-dim)", maxWidth: 560, wordBreak: "break-word" }}>
              {this.props.filePath}
            </div>
            {this.state.message && (
              <div style={{ fontSize: 12, color: "var(--text-dim)", maxWidth: 560, wordBreak: "break-word" }}>
                {this.state.message}
              </div>
            )}
          </div>
        </FileViewerEmptyState>
      </FileViewerRoot>
    );
  }
}
