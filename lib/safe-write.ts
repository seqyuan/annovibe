import { closeSync, constants, lstatSync, openSync, writeSync } from "fs";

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
