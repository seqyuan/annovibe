/**
 * `models.json` 的**写入目标**：符号链接要写穿，不能把链接本身换掉。
 *
 * 原子写是「临时文件 + rename 到目标路径」。当目标是符号链接（dotfiles 玩家的常见做法，
 * `~/.pi/agent/models.json -> ~/dotfiles/pi/models.json`）时，`rename` 落在**链接**上：
 * 链接被替换成一个普通文件，而链接指向的那份文件保持旧内容。从面板看一切正常（下次读到的
 * 是新文件），但用户版本控制里那份永远停在旧版本 —— 没有任何报错。
 *
 * 所以写盘前先把链接解析成真实路径，对真实路径做原子替换。三者分开处理：
 * - **不是链接**（含文件不存在）：按原路径写，与改动前一致。
 * - **指向存在的文件的链接**：解析后写真实路径，链接本身保留。
 * - **失效链接**（目标不存在）：**拒绝写**。`existsSync()` 对失效链接返回 false，
 *   上游会以为「文件还没建、可以随便写」；此时 rename 到链接路径等于悄悄把用户精心维护的
 *   链接换成普通文件。宁可让保存失败一次，也不做这个许诺之外的动作。
 *
 * pi-web 为同一件事写过同样的三段（`lib/models-config-store.ts` 的 `writeModelsConfig`），
 * 并在 `docs/agents/models.md` 里记下「`pi` 自己从不写 models.json」。
 */

import { existsSync, lstatSync, realpathSync } from "node:fs";

export type ModelsJsonTarget =
  /** `path` 是真正要 rename 的路径（链接已解析）。 */
  | { ok: true; path: string }
  /** 目标是失效的符号链接：调用方必须拒绝写盘，并把这件事说清楚。 */
  | { ok: false; reason: "dangling-link" };

/** 判断「这里有一个符号链接但它的目标不存在」。 */
export function isDanglingLink(path: string): boolean {
  let stats;
  try {
    stats = lstatSync(path, { throwIfNoEntry: false });
  } catch {
    return false;
  }
  if (!stats?.isSymbolicLink()) return false;
  return !existsSync(path);
}

/** 把 `models.json` 的写入目标解析成真实路径；失效链接拒绝写。 */
export function resolveModelsJsonTarget(path: string): ModelsJsonTarget {
  let stats;
  try {
    stats = lstatSync(path, { throwIfNoEntry: false });
  } catch {
    // lstat 失败（权限 / 奇怪的挂载）不算链接问题：交给后面的写入去报它自己的错。
    return { ok: true, path };
  }
  // 文件不存在 → 新建；普通文件 → 原地替换。两者都按原路径写。
  if (!stats || !stats.isSymbolicLink()) return { ok: true, path };
  try {
    return { ok: true, path: realpathSync(path) };
  } catch {
    return { ok: false, reason: "dangling-link" };
  }
}
