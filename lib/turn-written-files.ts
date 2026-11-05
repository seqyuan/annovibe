import type { AssistantContentBlock, ToolResultMessage } from "./types";
import { isContentBlock } from "./content-blocks.ts";

export interface WrittenFile {
  /** Resolved absolute path. */
  filePath: string;
  /** Path relative to cwd when possible. */
  relativePath: string;
}

const FILE_WRITING_TOOLS = new Set([
  "write",
  "edit",
  "multi_edit",
  "str_replace_editor",
  "create_file",
]);

function resolveWrittenPath(rawPath: string, cwd?: string): string {
  const value = rawPath.trim().replace(/\\/g, "/");
  if (value.startsWith("/") || /^[A-Za-z]:\//.test(value)) return value;
  if (!cwd) return value;
  return `${cwd.replace(/\/+$/, "")}/${value.replace(/^\.\//, "")}`;
}

function readToolPath(input: Record<string, unknown> | undefined): string | null {
  if (!input) return null;
  const value = input.file_path ?? input.path ?? input.filePath ?? input.target_file;
  return typeof value === "string" && value.trim() ? value : null;
}

/**
 * Collect the distinct files a single assistant turn actually wrote.
 *
 * Every entry is derived from a write/edit tool call whose result arrived and
 * did not error — never from the reply text. A path the assistant merely
 * mentions in prose is not evidence that a file was touched.
 */
export function extractTurnWrittenFiles(
  content: AssistantContentBlock[] | undefined,
  toolResults: Map<string, ToolResultMessage> | undefined,
  cwd?: string,
): WrittenFile[] {
  if (!content?.length) return [];

  const seen = new Set<string>();
  const files: WrittenFile[] = [];

  for (const block of content) {
    if (!isContentBlock(block) || block.type !== "toolCall") continue;
    if (!FILE_WRITING_TOOLS.has(block.toolName)) continue;

    const result = toolResults?.get(block.toolCallId);
    if (!result || result.isError) continue;

    const rawPath = readToolPath(block.input);
    if (!rawPath) continue;

    const resolved = resolveWrittenPath(rawPath, cwd);
    if (seen.has(resolved)) continue;
    seen.add(resolved);

    const prefix = cwd ? `${cwd.replace(/\/+$/, "")}/` : "";
    const relativePath = prefix && resolved.startsWith(prefix)
      ? resolved.slice(prefix.length)
      : resolved;

    files.push({ filePath: resolved, relativePath });
  }

  return files;
}
