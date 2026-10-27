> 状态：**已完成**（0.8.136 发版）。仅作回溯参考，不要再执行。

# 任务：实现 Skills 更新检查

工作目录：`/Volumes/data/github/seqyuan/annovibe`

先读：

- `AGENTS.md`
- `docs/NEXT-SESSION-HANDOFF.md`
- `docs/prompts/00-context-primer.md`
- `app/api/skills/route.ts`
- `app/api/skills/install/route.ts`
- `app/api/skills/search/route.ts`
- `components/SkillsConfig.tsx`
- `lib/npx.ts`

参考实现（pi-web 0.84，可直接阅读，不要整体复制）：

- `/Volumes/process/tmp/agents/pi-web/lib/skill-lock.ts`
- `/Volumes/process/tmp/agents/pi-web/lib/skill-updates.ts`
- `/Volumes/process/tmp/agents/pi-web/lib/skills-service.ts`
- `/Volumes/process/tmp/agents/pi-web/app/api/skills/check/route.ts`
- `/Volumes/process/tmp/agents/pi-web/app/api/skills/update/route.ts`
- `/Volumes/process/tmp/agents/pi-web/components/SkillsConfig.tsx`（update 相关区域）

## 目标

让用户在 Skills 设置页看到已安装 skill 是否有上游更新，并能一键更新。检查必须是**显式动作**，不能在 GET `/api/skills` 时自动触网。

## 现状

- `app/api/skills/route.ts` 使用 `DefaultResourceLoader` 返回 skills，但没有安装来源/版本。
- 安装走 `npx skills add ... --agent pi`。
- 没有读取 `~/.agents/.skill-lock.json` / `$XDG_STATE_HOME/skills/.skill-lock.json`。

## 实施步骤

### 1. 读取 lock 并标注安装信息

新增 `lib/skill-lock.ts`（可参考 pi-web）：

- 读取全局 lock：`$XDG_STATE_HOME/skills/.skill-lock.json`，否则 `~/.agents/.skill-lock.json`
- 读取项目 lock（如存在）：项目根 `.agents/.skill-lock.json`
- 解析字段：`source`、`sourceType`、`skillPath`、`ref`、`skillFolderHash`、`computedHash`
- 输出 `SkillInstallInfo`：

```ts
export type SkillInstallScope = "global" | "project";

export interface SkillInstallInfo {
  package: string;      // skill 名
  scope: SkillInstallScope;
  source: string;       // github owner/repo 或 npm 包
  sourceType: "github" | "npm" | "git" | string;
  skillPath?: string;
  ref?: string;
  versionHash?: string; // lock 中的 hash
}
```

- 给 `/api/skills` 的每个 skill 附带 `install?: SkillInstallInfo`
- 保持向后兼容：没有 lock 或字段缺失时不要报错

### 2. 更新检查

新增 `lib/skill-updates.ts`：

- 纯函数优先：
  - `skillUpdateKey(install)`
  - `buildSkillUpdateArgs(install)`
  - `compareVersionHash(current, latest)`
- 远程检查：
  - GitHub：`https://api.github.com/repos/<source>/git/trees/<ref>?recursive=1`
  - 可选 `GITHUB_TOKEN` / `GH_TOKEN`
  - `AbortSignal.timeout(...)`，默认 15s
  - 可注入 `fetcher` / `resolveGitTreeHash`，便于单测
- 返回：

```ts
type SkillUpdateState = "up-to-date" | "update-available" | "unknown" | "error";

interface SkillUpdateResult {
  package: string;
  scope: SkillInstallScope;
  state: SkillUpdateState;
  currentVersion?: string;
  latestVersion?: string;
  message?: string;
}
```

- 单项失败只标记该 skill 的 `state: "error"`，不要 500 整个请求
- 不要自动检查 npm/git；GitHub tree 检查是首选

### 3. API

新增：

- `POST /api/skills/check` body `{ cwd, package?, scope? }`
  - `cwd` 必须通过 `getAllowedFileRoots()` / `isExistingFilePathAllowed()`
  - 不传 package 时检查所有有 install 信息的 skill
  - 返回 `{ updates: SkillUpdateResult[] }`
- `POST /api/skills/update` body `{ cwd, package, scope }`
  - 用 `lib/npx.ts` 执行 `npx skills add ... --skill <name> -y --agent pi`
  - scope === "global" 时加 `-g`
  - 设置 timeout、捕获输出
  - 更新成功后返回 `{ success: true, output }`
  - 更新失败返回 4xx/5xx + 可读错误

注意：不要把 `package`/`source` 直接拼进 shell 字符串；使用 execFile 参数数组。

### 4. UI

修改 `components/SkillsConfig.tsx`：

- 在工具栏加 “Check updates” 按钮
- 检查中显示 loading；结果按 skill 显示：
  - `update-available`：badge + “Update” 按钮
  - `up-to-date`：绿色小标记
  - `error`：红色 tooltip / 文本
- Update 调 `/api/skills/update`，完成后刷新 skills 列表
- 没有 install 信息的 skill 不显示更新状态
- 不要自动检查；用户点击才请求

### 5. 测试

新增纯函数测试（不触网）：

- lock 路径解析（global / project / XDG）
- `SkillInstallInfo` 归一化
- `buildSkillUpdateArgs` 的 global/project 参数
- hash 比较
- 缺失/畸形 lock 的容错

如果方便，用可注入 fetcher 测试 GitHub tree 解析。

## 验收

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test
```

手动：

- 没有网络时 Skills 列表仍正常显示
- 点击 Check updates 才发请求
- 单个 skill 检查失败不影响其他 skill
- 更新成功后 skill 列表刷新

## 约束

- 不要修改现有 install/search 行为
- 不要在 GET `/api/skills` 里做网络请求
- 不要提交 commit / bump 版本
- 最后报告改动文件、API 契约、验证结果和风险
