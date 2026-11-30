/**
 * `lib/command-env.ts` 的 SDK 半边：两个注入点，一份判定。
 *
 * - **shell 模式**（`!cmd` / `!!cmd`）：`AgentSession.executeBash()` 接受 `operations`，
 *   包一层 pi 自己的本地后端，在 `exec` 里净化 env。这一层的 env 来自调用方，所以还要
 *   把 SDK 托管的 `bin/` 前置回 PATH（`getShellEnv()` 做过这一步，但它不导出）。
 * - **模型 bash 工具**：SDK 原生的 `BashToolOptions.spawnHook` 在 `getShellEnv()`
 *   **之后**被调用，拿到的 env 已含 `bin/` 与 `PI_*` 会话变量，所以只净化、不补 PATH。
 */

import { join } from "node:path";
import {
  createBashToolDefinition,
  createLocalBashOperations,
  getAgentDir,
  type BashOperations,
  type ExtensionAPI,
  type InlineExtension,
} from "@earendil-works/pi-coding-agent";

import { sanitizeCommandEnv, withAgentBinPath } from "./command-env.ts";

export function createSanitizedBashOperations(options?: { shellPath?: string }): BashOperations {
  const local = createLocalBashOperations({ shellPath: options?.shellPath });
  return {
    exec: (command, cwd, execOptions) => local.exec(command, cwd, {
      ...execOptions,
      env: withAgentBinPath(
        sanitizeCommandEnv(execOptions.env ?? process.env),
        join(getAgentDir(), "bin"),
      ),
    }),
  };
}

/**
 * 同名覆盖内置 `bash`。名字必须保持 `bash`：preset 推断是精确集合比对
 * （`lib/tool-presets.ts`），换个名字会让每个现有会话落到兜底 preset。
 *
 * `replaceable: true` 是 SDK 原生的「用户扩展优先」：inline 扩展排在用户扩展**之后**，
 * 不加这个标记就会覆盖用户接管 `bash` 的扩展（沙箱 / 远程），并报一条
 * `Tool "bash" conflicts with …`。实测（2026-11-30，DefaultResourceLoader 探针）：
 * 加上之后本扩展整条被丢弃、零诊断；不加则两条都在、inline 赢。
 *
 * `defaultActive: false`：扩展工具默认「注册即激活」，会绕过用户的工具开关。
 */
export function annoVibeCommandEnvExtension(options: {
  cwd: string;
  shellPath?: string;
  commandPrefix?: string;
}): InlineExtension {
  return {
    name: "annovibe-command-env",
    hidden: true,
    replaceable: true,
    factory: (pi: ExtensionAPI) => {
      pi.registerTool({
        ...createBashToolDefinition(options.cwd, {
          commandPrefix: options.commandPrefix,
          shellPath: options.shellPath,
          spawnHook: (context) => ({ ...context, env: sanitizeCommandEnv(context.env) }),
        }),
        defaultActive: false,
      });
    },
  };
}