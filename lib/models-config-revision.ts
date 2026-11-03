import { createHash } from "node:crypto";

/**
 * `models.json` 的并发版本号：**内容 sha256 的前 32 位 hex**。
 *
 * 为什么不用 mtime + size：写盘走 `writePrivateFileAtomicSync()`（临时文件 + rename），
 * 一次「内容完全没变的重存」也会换掉 mtime —— 那会把用户自己的保存变成假冲突。
 * 内容 hash 只随字节变化，幂等重存得到同一个 revision。
 *
 * 空/缺文件返回 `""`：客户端据此判断「第一次保存」，服务端据此判断「没有可比对的基线」。
 */
export function modelsConfigRevision(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  return createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 32);
}
