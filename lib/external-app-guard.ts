import { lstatSync } from "fs";
import { resolve } from "path";
import { isExistingFilePathAllowed } from "./file-access.ts";
import { realpathForSecurity } from "./realpath.ts";

export class ExternalAppInputError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ExternalAppInputError";
    this.status = status;
  }
}

export const EXTERNAL_APP_OUTSIDE_MESSAGE = "File must be inside the active project.";
export const EXTERNAL_APP_NOT_FOUND_MESSAGE = "File not found.";

export const EXTERNAL_APP_ENV_DENY = [
  "ANNOVIBE_INTERNAL_TOKEN",
  "ANNOVIBE_AUTH_SECRET",
  "PIDEX_AUTH_SECRET",
  "ANNOVIBE_GATEWAY_TOKEN",
  "ANNOVIBE_PASSWORD",
  "PIDEX_PASSWORD",
] as const;

export function assertExternalAppPaths(
  cwdInput: string,
  filePathInput: string,
  allowedRoots: Iterable<string>,
): { cwd: string; filePath: string } {
  const cwd = resolve(cwdInput);
  const filePath = resolve(filePathInput);
  // 这里曾经是 `isExistingFilePathAllowed(cwd, [cwd])` —— 拿 cwd 和它自己比包含关系，
  // 除了证明「这个目录存在」之外什么都没证明，看起来却像一道授权检查。真正拦住越界
  // 一直靠调用方（`POST /api/apps` 的 `assertProjectWriteAllowed`），于是这个假防线
  // 只会让下一个调用方以为它已经授权过了。
  //
  // `allowedRoots` 是**必填**参数（安全开关不给默认值，同 `buildSubagentCeiling()` 的
  // `projectTrusted`）：少传一次会变成编译错误，而不是一次静默的放行。
  if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
    throw new ExternalAppInputError(403, EXTERNAL_APP_OUTSIDE_MESSAGE);
  }
  try {
    const st = lstatSync(filePath);
    if (!st.isFile() && !st.isSymbolicLink()) {
      throw new ExternalAppInputError(404, EXTERNAL_APP_NOT_FOUND_MESSAGE);
    }
  } catch (error) {
    if (error instanceof ExternalAppInputError) throw error;
    throw new ExternalAppInputError(404, EXTERNAL_APP_NOT_FOUND_MESSAGE);
  }
  if (!isExistingFilePathAllowed(filePath, [cwd])) {
    throw new ExternalAppInputError(403, EXTERNAL_APP_OUTSIDE_MESSAGE);
  }
  const realFile = realpathForSecurity(filePath);
  if (!lstatSync(realFile).isFile()) {
    throw new ExternalAppInputError(404, EXTERNAL_APP_NOT_FOUND_MESSAGE);
  }
  return { cwd: realpathForSecurity(cwd), filePath: realFile };
}

export function scrubExternalAppEnv(
  parent: NodeJS.ProcessEnv,
  extra: Readonly<Record<string, string | undefined>>,
): NodeJS.ProcessEnv {
  const deny = new Set<string>(EXTERNAL_APP_ENV_DENY);
  // Next.js marks ProcessEnv.NODE_ENV as required, so a fresh map is cast.
  const env = {} as NodeJS.ProcessEnv;
  for (const [key, value] of Object.entries(parent)) {
    if (value === undefined || deny.has(key)) continue;
    env[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined || deny.has(key)) continue;
    env[key] = value;
  }
  return env;
}
