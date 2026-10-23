export type FileViewerMode = "source" | "diff";

export interface FileViewerState {
  scrollTop?: number;
  previewMode?: boolean;
  viewMode?: FileViewerMode;
  wrapLines?: boolean;
}
