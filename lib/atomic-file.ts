import { randomUUID } from "crypto";
import { chmodSync, lstatSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "fs";
import { basename, dirname, join } from "path";

/**
 * Replace a file atomically. `rename` is atomic on the same filesystem, so a
 * crash mid-write leaves the original intact.
 *
 * Pass `mode` when the target must keep a specific permission (session files use
 * the process default); omit it to inherit the replaced file's mode when it
already exists, or the umask default otherwise.
 */
export function writeFileAtomicSync(path: string, contents: string, mode?: number): void {
  const dir = dirname(path);
  const tempPath = join(dir, `.${basename(path)}-${randomUUID()}.tmp`);
  let resolvedMode = mode;
  if (resolvedMode === undefined) {
    try {
      resolvedMode = statSync(path).mode & 0o777;
    } catch {
      resolvedMode = undefined; // new file: let the umask decide
    }
  }
  let operationFailed = false;

  try {
    writeFileSync(tempPath, contents, {
      encoding: "utf8",
      flag: "wx",
      ...(resolvedMode !== undefined ? { mode: resolvedMode } : {}),
      flush: true,
    });
    // `writeFileSync`'s `mode` is masked by the process umask (0664 & ~022 = 0644),
    // so an atomic replace silently tightened session files on any host with the
    // common 022 umask. chmod is not masked: it sets the bits we asked for.
    if (resolvedMode !== undefined) chmodSync(tempPath, resolvedMode);
    renameSync(tempPath, path);
  } catch (error) {
    operationFailed = true;
    throw error;
  } finally {
    try {
      unlinkSync(tempPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !operationFailed) {
        throw error;
      }
    }
  }
}

/**
 * Replace a file atomically without exposing credentials through default
 * process permissions. The caller must create the parent directory first.
 *
 * `mode: 0o600` keeps `models.json` / `auth.json` private regardless of the
 * process umask.
 */
export function writePrivateFileAtomicSync(path: string, contents: string): void {
  writeFileAtomicSync(path, contents, 0o600);
}

/**
 * 原子替换，但**写穿符号链接**：链接本身保留，它指向的那份才是被替换的。
 *
 * `writeFileAtomicSync()` 的最后一步是 `rename`，而 rename 落在**链接**上 —— 链接被换成
 * 一个普通文件，链接指向的那份保持旧内容。从面板看一切正常（下次读到的是新文件），
 * 用户版本控制里的那份却永远停在旧版本，而且没有任何报错。dotfiles 玩家的
 * `~/.pi/agent/SOUL.md -> ~/dotfiles/.../SOUL.md` 就是这个形状。
 *
 * 这与 `lib/models-config-target.ts` 记下的是同一件事（那边是 `models.json`，这里是
 * 人设 / 记忆 / 设置 / `SKILL.md`）：两处不能合成一个模块（`atomic-file.ts` 是零依赖的
 * 写入原语，反过来 import 一个“models 配置”模块会把层次倒过来），所以规则重复一次、
 * 理由写在这里。
 *
 * **失效链接拒绝写**：`existsSync()` 对它返回 false，调用方会以为“文件还没建、随便写”，
 * 而 rename 会悄悄把用户精心维护的链接换成普通文件。宁可让这次保存失败并报错。
 */
export function writeFileAtomicResolvingLinksSync(path: string, contents: string, mode?: number): void {
  writeFileAtomicSync(resolveLinkTargetForWrite(path), contents, mode);
}

function resolveLinkTargetForWrite(path: string): string {
  let stats;
  try {
    stats = lstatSync(path, { throwIfNoEntry: false });
  } catch {
    // lstat 本身失败（权限 / 奇怪的挂载）不是链接问题：交给后面的写入报它自己的错。
    return path;
  }
  // 不存在 → 新建；普通文件 → 原地替换。两者都按原路径写。
  if (!stats || !stats.isSymbolicLink()) return path;
  try {
    return realpathSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // 只有“目标不存在”才是失效链接（用户能修：修好链接或删掉它）。
    // ELOOP（链接自指）与 EACCES（链接指向无权限的目录）是两个不同的问题，
    // 把它们也叫 DANGLING_LINK 会送给用户一句修不好它的建议，并掩盖真实原因。
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    const dangling = new Error(`refusing to write through a dangling symlink: ${path}`) as NodeJS.ErrnoException;
    dangling.code = DANGLING_LINK_CODE;
    throw dangling;
  }
}

/**
 * 失效链接的稳定 code。“链接坏了”是**用户能修**的状态（修好链接 / 删掉它），
 * 不是内部错误 —— 路由应当给它 409 + 一句可操作文案（同
 * `MODELS_JSON_FAILURE_MESSAGE["dangling-link"]` 的处置），而不是 500 `Internal server error`。
 */
export const DANGLING_LINK_CODE = "DANGLING_LINK";

/** 调用方判断“这次写盘失败是因为目标是个失效符号链接”。 */
export function isDanglingLinkWriteError(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && (error as { code?: unknown }).code === DANGLING_LINK_CODE;
}

/**
 * 失效链接的面向用户文案（路由用 409 返回它）。
 *
 * 与 `MODELS_JSON_FAILURE_MESSAGE["dangling-link"]` 同一个立场：这是一个**用户能修**的
 * 状态，不能压成 500 `Internal server error` —— 那句话什么也没告诉人，而用户只需要去修
 * 一个链接。
 */
export const DANGLING_LINK_MESSAGE =
  "Refusing to save: this path is a dangling symbolic link. Repair or remove the link, then try again.";
