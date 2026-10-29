"use client";

import { TerminalOutput } from "@/components/TerminalOutput";
import {
  extractLocalImagePreviewPaths,
  ImagePreviewGrid,
  LocalImagePathPreviewGrid,
  ToolResultPreview,
  uniqueImagePaths,
  visibleToolResultText,
} from "@/components/ToolResultPreview";
import { scanWindows } from "@/lib/text-window";
import type { ImageContent, ToolResultMessage } from "@/lib/types";

export interface ToolCallContentModel {
  inputText: string;
  displayResultText: string | null;
  resultImages: ImageContent[];
  resultIsEmpty: boolean;
  inputImagePaths: string[];
  resultImagePaths: string[];
  mergedImagePaths: string[];
  collapsedPreviewPaths: string[];
}

interface BuildToolCallContentModelOptions {
  input: unknown;
  result?: ToolResultMessage;
  cwd?: string;
  /**
   * Only scan this many characters for local image paths. Collapsed previews
   * pass `TOOL_PREVIEW_SCAN_CHARS` so a multi-megabyte log does not run the
   * path regexes (twice) on every reload; expansion omits it.
   */
  scanLimit?: number;
  /** With `scanLimit` set, also scan the tail window. Used by always-open bash output. */
  scanTail?: boolean;
  /** Passed to the tail window. Ignored when `scanLimit` is omitted. */
  scanOverlap?: number;
}

interface ToolCallCollapsedPreviewProps {
  model: ToolCallContentModel;
  background?: string;
  maxHeight?: number;
}

interface ToolCallExpandedContentProps {
  model: ToolCallContentModel;
  result?: ToolResultMessage;
  showUnavailableWhenMissing?: boolean;
  unavailableLabel?: string;
  inputMaxHeight?: number;
  inputBackground?: string;
  inputTextColor?: string;
  showInputBorderTop?: boolean;
}

interface ToolCallInputProps {
  model: ToolCallContentModel;
  inputMaxHeight?: number;
  inputBackground?: string;
  inputTextColor?: string;
  showBorderTop?: boolean;
}

interface ToolCallOutputProps {
  model: ToolCallContentModel;
  result?: ToolResultMessage;
  showUnavailableWhenMissing?: boolean;
  unavailableLabel?: string;
}

export function getToolCallInputText(input: unknown): string {
  return JSON.stringify(input ?? {}, null, 2);
}

export function buildToolCallContentModel({
  input,
  result,
  cwd,
  scanLimit,
  scanTail,
  scanOverlap,
}: BuildToolCallContentModelOptions): ToolCallContentModel {
  const inputText = getToolCallInputText(input);
  const resultText = result
    ? result.content
        .filter((block): block is { type: "text"; text: string } => block.type === "text")
        .map((block) => block.text)
        .join("\n")
    : null;
  const resultImages: ImageContent[] = result
    ? result.content.flatMap((block, blockIndex) => (
        block.type === "image"
          ? [{ ...block, blockIndex, toolCallId: result.toolCallId }]
          : []
      ))
    : [];
  const displayResultText = visibleToolResultText(resultText, resultImages.length > 0);
  const resultIsEmpty = displayResultText === null
    ? false
    : (displayResultText.trim() === "(no output)" || displayResultText.trim() === "");
  const pieces = (value: string | null | undefined): string[] => {
    if (!value) return [];
    if (scanLimit == null) return [value];
    return scanWindows(value, scanLimit, { tail: scanTail, overlap: scanOverlap });
  };
  const inputImagePaths = uniqueImagePaths(
    pieces(inputText).flatMap((part) => extractLocalImagePreviewPaths(part, cwd)),
  );
  const resultImagePaths = uniqueImagePaths(
    pieces(displayResultText).flatMap((part) => extractLocalImagePreviewPaths(part, cwd)),
  );
  const mergedImagePaths = uniqueImagePaths([...resultImagePaths, ...inputImagePaths]);
  const collapsedPreviewPaths = resultImagePaths.length > 0 ? resultImagePaths : inputImagePaths;

  return {
    inputText,
    displayResultText,
    resultImages,
    resultIsEmpty,
    inputImagePaths,
    resultImagePaths,
    mergedImagePaths,
    collapsedPreviewPaths,
  };
}

export function ToolCallCollapsedPreview({
  model,
  background = "transparent",
  maxHeight = 280,
}: ToolCallCollapsedPreviewProps) {
  if (model.resultImages.length === 0 && model.collapsedPreviewPaths.length === 0) {
    return null;
  }

  return (
    <div
      style={{
        padding: "0 10px 10px",
        background,
      }}
    >
      {model.resultImages.length > 0 && <ImagePreviewGrid images={model.resultImages} maxHeight={maxHeight} />}
      {model.collapsedPreviewPaths.length > 0 && (
        <LocalImagePathPreviewGrid imagePaths={model.collapsedPreviewPaths} maxHeight={maxHeight} />
      )}
    </div>
  );
}

export function ToolCallInput({
  model,
  inputMaxHeight = 280,
  inputBackground = "var(--bg-subtle)",
  inputTextColor = "var(--text-muted)",
  showBorderTop = false,
}: ToolCallInputProps) {
  const input = (
    <TerminalOutput
      text={model.inputText}
      maxHeight={inputMaxHeight}
      collapsible
      textColor={inputTextColor}
      background={inputBackground}
    />
  );

  if (!showBorderTop) {
    return input;
  }

  return <div style={{ borderTop: "1px solid var(--border)" }}>{input}</div>;
}

export function ToolCallOutput({
  model,
  result,
  showUnavailableWhenMissing = false,
  unavailableLabel = "Result not available",
}: ToolCallOutputProps) {
  if (result) {
    return (
      <ToolResultPreview
        text={model.displayResultText ?? ""}
        isEmpty={model.resultIsEmpty}
        isError={result.isError ?? false}
        images={model.resultImages}
        imagePaths={model.mergedImagePaths}
      />
    );
  }

  if (!showUnavailableWhenMissing) {
    return null;
  }

  return (
    <div
      style={{
        padding: "8px 10px",
        borderTop: "1px solid var(--border)",
        color: "var(--text-dim)",
        fontSize: 12,
        fontStyle: "italic",
      }}
    >
      {unavailableLabel}
    </div>
  );
}

export function ToolCallExpandedContent({
  model,
  result,
  showUnavailableWhenMissing = false,
  unavailableLabel = "Result not available",
  inputMaxHeight = 280,
  inputBackground = "var(--bg-subtle)",
  inputTextColor = "var(--text-muted)",
  showInputBorderTop = false,
}: ToolCallExpandedContentProps) {
  return (
    <>
      <ToolCallInput
        model={model}
        inputMaxHeight={inputMaxHeight}
        inputBackground={inputBackground}
        inputTextColor={inputTextColor}
        showBorderTop={showInputBorderTop}
      />
      <ToolCallOutput
        model={model}
        result={result}
        showUnavailableWhenMissing={showUnavailableWhenMissing}
        unavailableLabel={unavailableLabel}
      />
    </>
  );
}
