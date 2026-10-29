import { dirname } from "path";

export interface RevealInvocation {
  command: string;
  args: string[];
}

/**
 * Build an argv for revealing a path in the OS file manager.
 * The path is always one argument — never interpolated into a shell string.
 */
export function buildRevealInvocation(
  platform: NodeJS.Platform,
  targetPath: string,
  isDir: boolean,
): RevealInvocation {
  if (platform === "darwin") {
    return isDir
      ? { command: "open", args: [targetPath] }
      : { command: "open", args: ["-R", targetPath] };
  }
  if (platform === "win32") {
    // explorer.exe /select,<path> — the path stays a single argv entry.
    return { command: "explorer", args: ["/select,", targetPath] };
  }
  return { command: "xdg-open", args: [isDir ? targetPath : dirname(targetPath)] };
}
