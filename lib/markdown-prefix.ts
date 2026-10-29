import { parseMarkdownIntoBlocks } from "streamdown";

export const UNSTABLE_TAIL_BLOCKS = 2;
export const MARKDOWN_PREFIX_MIN_CHARS = 2048;
/** Same threshold as lib/render-limits.ts MARKDOWN_FUSE_CHARS. */
export const MARKDOWN_PREFIX_FUSE_CHARS = 100_000;

export interface MarkdownPrefixState {
  prefix: string;
  tail: string;
  frozenBlockCount: number;
  /** Characters actually passed to parseMarkdownIntoBlocks. Zero when it was not called. */
  lexedChars: number;
}

const FENCE_RE = /^( {0,3})(`{3,}|~{3,})/;
/** CommonMark link/image reference definition. Document-scoped — cannot span two Streamdown trees. */
const REF_DEF_RE = /^ {0,3}\[[^\]\n]{1,999}\]:[ \t]+\S/;
/** Label-only line; CommonMark allows the destination URL on the next line. */
const REF_DEF_LABEL_ONLY_RE = /^ {0,3}\[[^\]\n]{1,999}\]:[ \t]*$/;

/** True when the markdown contains a reference definition outside a fence. */
export function hasReferenceDefinitions(content: string): boolean {
  let fence: { char: string; len: number } | null = null;
  for (const line of content.split("\n")) {
    if (fence) {
      const match = FENCE_RE.exec(line);
      if (match && match[2][0] === fence.char && match[2].length >= fence.len) fence = null;
      continue;
    }
    const open = FENCE_RE.exec(line);
    if (open) {
      fence = { char: open[2][0], len: open[2].length };
      continue;
    }
    if (REF_DEF_RE.test(line) || REF_DEF_LABEL_ONLY_RE.test(line)) return true;
  }
  return false;
}

/**
 * Line scan for open fences / odd $$ pairs inside a candidate prefix.
 * Not a complete CommonMark fence detector (blockquote fences, 4-space
 * indented fences inside lists remain blind spots). The real seam safety is
 * leaving the last {@link UNSTABLE_TAIL_BLOCKS} blocks unfrozen.
 */
export function isSafeFrozenPrefix(prefix: string): boolean {
  let fence: { char: string; len: number } | null = null;
  let dollars = 0;
  for (const line of prefix.split("\n")) {
    if (fence) {
      const match = FENCE_RE.exec(line);
      if (match && match[2][0] === fence.char && match[2].length >= fence.len) fence = null;
      continue;
    }
    const open = FENCE_RE.exec(line);
    if (open) {
      fence = { char: open[2][0], len: open[2].length };
      continue;
    }
    const pairs = line.match(/\$\$/g);
    if (pairs) dollars += pairs.length;
  }
  return fence === null && dollars % 2 === 0;
}

function unchanged(content: string): MarkdownPrefixState {
  return { prefix: "", tail: content, frozenBlockCount: 0, lexedChars: 0 };
}

function freezeFromBlocks(blocks: string[], lexedChars: number): MarkdownPrefixState | null {
  if (blocks.join("") === "" && blocks.length === 0) return null;
  const head = blocks.slice(0, -UNSTABLE_TAIL_BLOCKS);
  const tail = blocks.slice(-UNSTABLE_TAIL_BLOCKS).join("");
  const prefix = head.join("");
  if (!prefix || !tail) return null;
  if (prefix.length < MARKDOWN_PREFIX_MIN_CHARS) return null;
  if (!isSafeFrozenPrefix(prefix)) return null;
  return { prefix, tail, frozenBlockCount: head.length, lexedChars };
}

export function nextMarkdownPrefix(
  previous: MarkdownPrefixState | null,
  content: string,
): MarkdownPrefixState {
  if (content.length <= MARKDOWN_PREFIX_MIN_CHARS || content.length > MARKDOWN_PREFIX_FUSE_CHARS) {
    return unchanged(content);
  }
  // Reference definitions are document-scoped. Two Streamdown trees would each
  // miss the other half — keep one tree for the whole message.
  if (hasReferenceDefinitions(content)) {
    return unchanged(content);
  }

  const prevPrefix = previous?.prefix ?? "";
  if (prevPrefix && content.startsWith(prevPrefix) && isSafeFrozenPrefix(prevPrefix)) {
    const slice = content.slice(prevPrefix.length);
    const blocks = parseMarkdownIntoBlocks(slice);
    if (blocks.join("") === slice) {
      if (blocks.length <= UNSTABLE_TAIL_BLOCKS) {
        const tail = blocks.join("");
        if (prevPrefix + tail === content) {
          return {
            prefix: prevPrefix,
            tail,
            frozenBlockCount: previous?.frozenBlockCount ?? 0,
            lexedChars: slice.length,
          };
        }
      } else {
        const extra = blocks.slice(0, -UNSTABLE_TAIL_BLOCKS).join("");
        const tail = blocks.slice(-UNSTABLE_TAIL_BLOCKS).join("");
        const prefix = prevPrefix + extra;
        if (
          tail
          && prefix.length >= MARKDOWN_PREFIX_MIN_CHARS
          && isSafeFrozenPrefix(prefix)
          && prefix + tail === content
        ) {
          const added = blocks.length - UNSTABLE_TAIL_BLOCKS;
          return {
            prefix,
            tail,
            frozenBlockCount: (previous?.frozenBlockCount ?? 0) + added,
            lexedChars: slice.length,
          };
        }
      }
    }
  }

  const blocks = parseMarkdownIntoBlocks(content);
  const lexedChars = content.length;
  if (blocks.join("") !== content) {
    return { prefix: "", tail: content, frozenBlockCount: 0, lexedChars };
  }
  return freezeFromBlocks(blocks, lexedChars) ?? {
    prefix: "",
    tail: content,
    frozenBlockCount: 0,
    lexedChars,
  };
}

export function markdownRenderPlan(
  content: string,
  previous: MarkdownPrefixState | null,
  opts: { isStreaming: boolean; gallery: boolean },
): { mode: "single" | "split"; state: MarkdownPrefixState | null; prefix: string; tail: string } {
  if (!opts.isStreaming || opts.gallery || content.length > MARKDOWN_PREFIX_FUSE_CHARS) {
    return { mode: "single", state: null, prefix: "", tail: content };
  }
  const state = nextMarkdownPrefix(previous, content);
  if (!state.prefix) {
    return { mode: "single", state, prefix: "", tail: state.tail };
  }
  return { mode: "split", state, prefix: state.prefix, tail: state.tail };
}
