export function normalizeFilePathSlashes(filePath: string): string {
  if (/^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith("\\\\")) {
    return filePath.replace(/\\/g, "/");
  }
  return filePath;
}

const WINDOWS_ABSOLUTE_RE = /^[A-Za-z]:[\\/]/;

export function normalizeResolvedPath(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath);
  const absolute = normalized.startsWith("/") || WINDOWS_ABSOLUTE_RE.test(normalized);
  if (WINDOWS_ABSOLUTE_RE.test(normalized)) return normalized;

  const parts: string[] = [];
  for (const part of normalized.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push(part);
      continue;
    }
    parts.push(part);
  }
  return `${absolute ? "/" : ""}${parts.join("/")}`;
}

export function getHomeDirFromCwd(cwd?: string): string | null {
  if (!cwd) return null;
  const normalized = normalizeFilePathSlashes(cwd);
  const unixHomeMatch = normalized.match(/^(\/Users\/[^/]+|\/home\/[^/]+)(?:\/|$)/);
  if (unixHomeMatch) return unixHomeMatch[1];
  const windowsHomeMatch = normalized.match(/^([A-Za-z]:\/Users\/[^/]+)(?:\/|$)/);
  if (windowsHomeMatch) return windowsHomeMatch[1];
  return null;
}

export function resolveLocalPath(rawPath: string, cwd?: string, baseFilePath?: string): string | null {
  let value = rawPath
    .trim()
    .replace(/^file:\/\//i, "")
    .replace(/[),.;:!?]+$/g, "");

  if (!value || value.startsWith("//")) return null;
  value = normalizeFilePathSlashes(value);

  if (value.startsWith("~/")) {
    const homeDir = getHomeDirFromCwd(cwd);
    return homeDir ? normalizeResolvedPath(`${homeDir}/${value.slice(2)}`) : null;
  }

  if (value.startsWith("/") || WINDOWS_ABSOLUTE_RE.test(value)) {
    return normalizeResolvedPath(value);
  }

  if (baseFilePath) {
    const normalizedBase = normalizeFilePathSlashes(baseFilePath);
    const index = normalizedBase.lastIndexOf("/");
    const baseDir = index >= 0 ? normalizedBase.slice(0, index) : "";
    return normalizeResolvedPath(`${baseDir}/${value}`);
  }

  if (!cwd) return null;
  return normalizeResolvedPath(`${cwd.replace(/\/+$/, "")}/${value.replace(/^\.?\//, "")}`);
}

export function encodeFilePathForApi(filePath: string): string {
  return normalizeFilePathSlashes(filePath)
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
}

export function getFileName(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath).replace(/\/+$/, "");
  return normalized.split("/").pop() ?? normalized;
}

export function getRelativeFilePath(filePath: string, cwd?: string): string {
  if (!cwd) return filePath;

  const normalizedFile = normalizeFilePathSlashes(filePath);
  const normalizedCwd = normalizeFilePathSlashes(cwd).replace(/\/$/, "");
  if (normalizedFile.startsWith(normalizedCwd + "/")) {
    return normalizedFile.slice(normalizedCwd.length + 1);
  }
  return filePath;
}

export function joinFilePath(parent: string, child: string): string {
  return `${normalizeFilePathSlashes(parent).replace(/\/$/, "")}/${child}`;
}
