/**
 * models.json 里凭据字段（`apiKey` 与 `headers` 的值）的**值解析**。
 *
 * SDK 的 schema 允许三种写法，`resolveConfigValue()` 在 `dist/core/resolve-config-value.js`
 * 里实现它们：
 * - 字面量 —— `sk-live-…`；
 * - 环境变量 —— `$OPENAI_API_KEY` / `${OPENAI_API_KEY}`；
 * - shell 命令 —— `!pass show openai`（取 stdout）。
 *
 * 为什么需要本地副本：`POST /api/models-config/discover` 自己拼请求（`fetch`），不经过
 * `ModelRuntime`，所以磁盘上写成 `$ENV_VAR` 的 key 到了探测请求里会原样当字面量发出去 →
 * 恒定 401。这个模块只做「解析成一次性的明文」，**不**参与落盘：models.json 里永远保留
 * `$ENV_VAR` / `!cmd` 原文（见 `lib/models-config-secrets.ts` 的写-only 语义）。
 *
 * 与 SDK 的三处有意差异（都是「网页端能接受、终端会失去耐心」的场景）：
 * - 只支持**整串**引用（`$NAME` / `${NAME}`），不做 SDK 那种 `"Bearer $TOKEN"` 模板插值 —
 *   探测要的是凭据本身，拼串需求可以写进 `!cmd`；
 * - 命令超时 **5s**（SDK 10s）：探测是一次 HTTP 请求，不可能为一个 header 等 10 秒；
 * - 输出上限 **64 KiB**，超了按失败处理 —— 一个读错文件的命令（`!cat ~/.zsh_history`）
 *   不该把几 MB 塞进请求头。
 *
 * 安全约束（凭据路径，改动前请先读）：
 * - 命令与输出**一律不记录**：不进日志、不进错误消息、不进响应。命令里可能直接嵌着 token，
 *   `!cat` 的输出就是凭据本身。错误一律吞成 `undefined`，调用方据此丢弃这个 header。
 * - 结果按**命令字符串**做 60s TTL 缓存（一次探测会为 apiKey + 多个 header 反复解析，
 *   同一个 `!cmd` 不该被执行 N 次），缓存里只有明文，进程内、不落盘。
 */

import { execFileSync } from "node:child_process";

/** 命令超时（毫秒）。探测路径比 SDK 的 10s 更严格，见文件头注释。 */
const COMMAND_TIMEOUT_MS = 5_000;
/** 命令结果缓存 TTL（毫秒）。 */
const COMMAND_CACHE_TTL_MS = 60_000;
/** 输出上限（字节）。超过即视为失败。 */
const MAX_OUTPUT_BYTES = 64 * 1024;
/** 合法环境变量名（POSIX 口径）。不匹配的 `$…` 按字面量处理。 */
const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface ResolveConfigValueOptions {
  /**
   * 环境变量来源，缺省 `process.env`。
   *
   * 存在的意义是测试可控（`resolveConfigValue("$X", { env: { X: "1" } })`），
   * 不是让调用方换成别的凭据来源 —— 与 SDK 的 `env` 参数同义。
   */
  env?: NodeJS.ProcessEnv;
}

/** `!cmd` 的结果缓存：命令字符串 → { 明文, 过期时间 }。 */
const commandCache = new Map<string, { value: string | undefined; expiresAt: number }>();

/**
 * 清空 `!cmd` 结果缓存（只给测试用）。
 *
 * 生产路径不需要：进程内 60s 后自然过期，凭据轮换不需要重启服务。
 */
export function clearResolvedConfigValueCache(): void {
  commandCache.clear();
}

/** `$NAME` / `${NAME}` → 变量名；不是整串引用时返回 `undefined`（按字面量处理）。 */
function envVarName(reference: string): string | undefined {
  if (reference.startsWith("${")) {
    if (!reference.endsWith("}")) return undefined;
    const name = reference.slice(2, -1);
    return ENV_VAR_NAME_RE.test(name) ? name : undefined;
  }
  if (reference.startsWith("$")) {
    const name = reference.slice(1);
    return ENV_VAR_NAME_RE.test(name) ? name : undefined;
  }
  return undefined;
}

/**
 * 解析一条凭据值。
 *
 * - 非字符串 / 空白 → `undefined`（没配，或只是编辑器里的空行）；
 * - `$NAME` / `${NAME}` → 环境变量的值；变量未设置或为空 → `undefined`；
 * - `!command` → 执行 shell 取 stdout（trim 后）；非零退出 / 超时 / 空输出 / 超大输出 → `undefined`；
 * - 其它 → `trim()` 后的字面量。
 *
 * 返回值是**明文**：调用方绝不能把它写进响应、日志或错误消息。
 */
export function resolveConfigValue(
  raw: string,
  options: ResolveConfigValueOptions = {},
): string | undefined {
  if (typeof raw !== "string") return undefined;
  // 先 trim：`" $FOO "` 这种粘贴带进来的空白不该让引用失效，字面量也统一去掉首尾空白
  // （`buildDiscoveryHeaders()` 反正也会 trim，这里提前规范化便于缓存命中）。
  const value = raw.trim();
  if (!value) return undefined;

  if (value.startsWith("!")) {
    const command = value.slice(1).trim();
    if (!command) return undefined;
    return runCommandCached(command);
  }

  const name = envVarName(value);
  if (name !== undefined) {
    const env = options.env ?? process.env;
    const envValue = env[name];
    // 空环境变量等同于没设置：空 header 值发出去只会让上游 401。
    return typeof envValue === "string" && envValue.trim() ? envValue.trim() : undefined;
  }

  return value;
}

/** 60s TTL 缓存包一层（失败结果也缓存：命令不通时不该每条 header 都重试一次）。 */
function runCommandCached(command: string): string | undefined {
  const now = Date.now();
  const cached = commandCache.get(command);
  if (cached && cached.expiresAt > now) return cached.value;
  const value = runCommand(command);
  commandCache.set(command, { value, expiresAt: now + COMMAND_CACHE_TTL_MS });
  return value;
}

/**
 * 执行 `!command`（受控执行：固定 `/bin/sh -c`、5s 超时、64 KiB 输出上限）。
 *
 * 一切失败都返回 `undefined` 且**不记录任何东西**：`error` 里带着命令（`spawnSync …`）
 * 或输出片段，打日志等于把凭据写进 `~/.pi/agent` 之外的日志文件。
 */
function runCommand(command: string): string | undefined {
  try {
    const output = execFileSync("/bin/sh", ["-c", command], {
      timeout: COMMAND_TIMEOUT_MS,
      encoding: "utf8",
      // stdin 不接、stderr 直接丢弃：命令不该读用户输入，也不该把噪音混进结果。
      stdio: ["ignore", "pipe", "ignore"],
      // 超限时 exec 自己抛 ENOBUFS（下面还有一次显式字节数检查兜底）。
      maxBuffer: MAX_OUTPUT_BYTES,
    });
    if (typeof output !== "string") return undefined;
    if (Buffer.byteLength(output, "utf8") > MAX_OUTPUT_BYTES) return undefined;
    return output.trim() || undefined;
  } catch {
    return undefined;
  }
}
