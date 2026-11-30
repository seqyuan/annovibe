/**
 * 宿主进程的 env 里既有**密钥**也有**宿主自己的运行时配置**，两样都不该进用户命令。
 *
 * SDK 的 bash 工具用 `getShellEnv()` = `{ ...process.env }` 起子进程
 * （`utils/shell.js`），而 `bin/pi-web.js` 会把 `ANNOVIBE_INTERNAL_TOKEN` 注入服务进程、
 * 读完 `ANNOVIBE_PASSWORD` 也不清除。于是 `!echo $ANNOVIBE_INTERNAL_TOKEN` 或模型自主
 * bash 就能把内部令牌 / 登录密码读进模型上下文与会话转录。`npx skills` 那条路同理
 * （第三方 npm 包拿到整份 env）。
 *
 * 这个模块是纯的（零 import），三个注入点共用同一份判定：shell 模式、模型 bash 工具、
 * `lib/npx.ts`。`lib/external-app-guard.ts` 的名单也从这里派生，避免两份名单漂移。
 */

/** 宿主密钥：一个都不许进子进程。 */
export const HOST_SECRET_ENV_NAMES = [
  "ANNOVIBE_INTERNAL_TOKEN",
  "ANNOVIBE_AUTH_SECRET",
  "PIDEX_AUTH_SECRET",
  "ANNOVIBE_GATEWAY_TOKEN",
  "ANNOVIBE_PASSWORD",
  "PIDEX_PASSWORD",
] as const;

/**
 * 宿主运行时：不是密钥，但描述的是**这个 Web 服务**，不是用户的项目。
 * `NODE_ENV=production` 尤其有害：用户命令里的 `npm install` 会因此剪掉 devDependencies。
 */
const HOST_RUNTIME_ENV_NAMES = ["PORT", "NODE_ENV"] as const;
const HOST_RUNTIME_ENV_PREFIXES = ["NEXT_"] as const;

export interface CommandEnvOptions {
  /** Windows 的 env 名字大小写不敏感；测试用参数注入，不读真实 platform。 */
  platform?: NodeJS.Platform;
}

function isHostRuntimeKey(upperKey: string): boolean {
  return (HOST_RUNTIME_ENV_NAMES as readonly string[]).includes(upperKey)
    || HOST_RUNTIME_ENV_PREFIXES.some((prefix) => upperKey.startsWith(prefix));
}

/** 拷贝后 delete，绝不改原对象（调用方传进来的常常就是 `process.env` 本身）。 */
export function sanitizeCommandEnv(
  env: NodeJS.ProcessEnv,
  options?: CommandEnvOptions,
): NodeJS.ProcessEnv {
  const foldCase = (options?.platform ?? process.platform) === "win32";
  const secrets = new Set<string>(HOST_SECRET_ENV_NAMES);
  const out = {} as NodeJS.ProcessEnv;
  for (const [key, value] of Object.entries(env)) {
    const probe = foldCase ? key.toUpperCase() : key;
    if (secrets.has(probe)) continue;
    if (isHostRuntimeKey(probe)) continue;
    out[key] = value;
  }
  return out;
}

/**
 * 把 SDK 的托管 bin 目录（`<agentDir>/bin`，放着 fd / rg）前置回 PATH。
 *
 * 为什么需要它：`getShellEnv()` 在 `{ ...process.env }` 之外**还做了这一步**，而它不从
 * 包主入口导出。shell 模式的包装层拿到的 env 已经含这一段，但如果哪天包装层改成从
 * `process.env` 起手，`pi` / `rg` 就会在 shell 模式里不可达 —— 这是一次静默的功能回退。
 * 语义与 `getShellEnv()` 一致：已经在 PATH 里就不重复加。
 */
export function withAgentBinPath(
  env: NodeJS.ProcessEnv,
  binDir: string,
  options?: CommandEnvOptions,
): NodeJS.ProcessEnv {
  const win32 = (options?.platform ?? process.platform) === "win32";
  const delimiter = win32 ? ";" : ":";
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const currentPath = env[pathKey] ?? "";
  const entries = currentPath.split(delimiter).filter(Boolean);
  if (!binDir || entries.includes(binDir)) return { ...env };
  return { ...env, [pathKey]: [binDir, currentPath].filter(Boolean).join(delimiter) };
}