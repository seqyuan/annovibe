import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, writeSync } from "fs";
import path from "path";

function loopError(filePath: string): NodeJS.ErrnoException {
  const error = new Error(`ELOOP: refusing to follow symlink ${filePath}`) as NodeJS.ErrnoException;
  error.code = "ELOOP";
  return error;
}

/**
 * 最后一段是符号链接时不创建、不覆盖目标。
 * Linux 上 O_NOFOLLOW 对最后一段链接返回 ELOOP，用来堵住 lstat 和 open 之间的替换。
 */
export function writeFileNoFollow(
  filePath: string,
  data: string | Buffer,
  options?: { exclusive?: boolean; mode?: number },
): void {
  try {
    if (lstatSync(filePath).isSymbolicLink()) throw loopError(filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ELOOP") throw error;
    if (code !== "ENOENT") throw error;
  }

  const flags = constants.O_WRONLY
    | constants.O_CREAT
    | constants.O_NOFOLLOW
    | (options?.exclusive ? constants.O_EXCL : constants.O_TRUNC);
  const fd = openSync(filePath, flags, options?.mode ?? 0o666);
  try {
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    let offset = 0;
    while (offset < buf.length) {
      const written = writeSync(fd, buf, offset, buf.length - offset);
      if (written <= 0) {
        const error = new Error("short write") as NodeJS.ErrnoException;
        error.code = "EIO";
        throw error;
      }
      offset += written;
    }
  } finally {
    closeSync(fd);
  }
}

function ensureDirectoryNoFollow(dirPath: string, mode: number): void {
  let exists = false;
  try {
    const st = lstatSync(dirPath);
    exists = true;
    if (st.isSymbolicLink()) throw loopError(dirPath);
    if (!st.isDirectory()) {
      const error = new Error(`ENOTDIR: not a directory, mkdir '${dirPath}'`) as NodeJS.ErrnoException;
      error.code = "ENOTDIR";
      throw error;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  if (!exists) {
    try {
      mkdirSync(dirPath, { mode });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (lstatSync(dirPath).isSymbolicLink()) throw loopError(dirPath);
    }
  }

  // O_DIRECTORY 单独使用会跟随符号链接；和 O_NOFOLLOW 合在一次 open 里得到 ENOTDIR。
  // O_NOFOLLOW 对最后一段链接返回 ELOOP，再用 fstat 确认 fd 是目录。
  const fd = openSync(dirPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(fd).isDirectory()) {
      const error = new Error(`ENOTDIR: not a directory, mkdir '${dirPath}'`) as NodeJS.ErrnoException;
      error.code = "ENOTDIR";
      throw error;
    }
  } finally {
    closeSync(fd);
  }
}

export function mkdirNoFollow(dirPath: string, options?: { recursive?: boolean; mode?: number }): void {
  const mode = options?.mode ?? 0o777;
  if (!options?.recursive) {
    ensureDirectoryNoFollow(dirPath, mode);
    return;
  }
  const absolute = path.resolve(dirPath);
  const root = path.parse(absolute).root;
  const segments = absolute.slice(root.length).split(path.sep).filter((segment) => segment.length > 0);
  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    ensureDirectoryNoFollow(current, mode);
  }
}
