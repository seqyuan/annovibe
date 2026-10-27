# AnnoVibe 借鉴 pi-web & 最新 pi 升级实施方案

> 基于 2026-07-26 分析：annovibe pi `0.80.2` → 最新 `0.82.1`，对齐 pi-web (pi `0.81.1`) 的特性

---

## 一、当前状态

| | annovibe | pi-web | 最新 pi |
|---|---------|--------|---------|
| pi 版本 | 0.80.2 (2026-06-23) | 0.81.1 (2026-07-21) | 0.82.1 (2026-07-25) |
| API 端点 | 20 个 | 24 个 | — |
| 差异 | 独有 Workbench/Plan/Goal/Subagent/GenUI | 独有 Plugins/Worktree/Auth/Session 导出 | 12+ 新版本特性 |

---

## 二、分阶段实施计划

### 阶段 1：Pi 版本升级 (0.80.2 → 0.82.1) 🔴

#### 1.1 Breaking Change 适配：`ModelRegistry` → `ModelRuntime`

**影响范围**：
- `lib/rpc-manager.ts` — `startRpcSession()` 中 `createAgentSessionServices()` 的 `modelRegistry` 选项已被 `modelRuntime` 替代
- `app/api/models/route.ts` — 模型列表获取 API 可能变化
- `app/api/models-config/route.ts` — 模型配置读写
- `hooks/useAgentSession.ts` — 前端模型列表加载

**改动要点**：

```typescript
// 旧 (0.80.2)
const services = await createAgentSessionServices({
  cwd, agentDir, settingsManager,
  resourceLoaderOptions: { ... },
});
// services.modelRegistry.find(provider, modelId)

// 新 (0.82.x)
const modelRuntime = await ModelRuntime.create({
  credentials: /* pi-ai CredentialStore */,
  cwd, agentDir, settingsManager,
});
const services = await createAgentSessionServices({
  cwd, agentDir, settingsManager, modelRuntime,
  resourceLoaderOptions: { ... },
});
// modelRuntime.getModel(provider, modelId)
```

**参考 pi-web**：pi-web 在 `rpc-manager.ts` 中已适配 `modelRuntime`，可直接参考实现。

**关键适配点**：
- `AgentSessionWrapper.send("set_model")` 中 `modelRegistry.find()` → `modelRuntime.getModel()`
- `modelRegistry` 类型 `ModelRegistryLike` → `ModelRuntime` 类型
- `/api/models` 返回的 model 结构可能变化（`input` 字段等）

#### 1.2 版本跳级变更摘要

| 版本 | 关键变更 | annovibe 影响 |
|------|---------|--------------|
| 0.80.8 | ModelRuntime 重构、动态模型目录刷新 | rpc-manager 大改 |
| 0.81.0 | tools/compaction 用量计费 | sessionStats 可展示更多维度 |
| 0.81.1 | compaction 重试事件推送 | SSE 新增 retry 事件类型 |
| 0.82.0 | 流式 bash 执行事件 | Web UI 可展示实时 bash 输出 |
| 0.82.1 | Claude Opus 5、gateway bearer auth | 模型选择器适配 |

#### 1.3 升级步骤

```
1. npm install @earendil-works/pi-coding-agent@0.82.1
2. 适配 ModelRuntime API (rpc-manager.ts, models API)
3. 适配模型选择器 (handleModelChange, useAgentSession)
4. 适配 compaction 事件 (compaction_retry_*)
5. 可选：接入流式 bash 事件
6. typecheck + lint
7. 在测试项目运行 dev，验证基础聊天流程
```

---

### 阶段 2：接入 pi-web 核心特性 🔴

#### 2.1 运行中 Sessions SSE (`/api/agent/running/events`)

**目标**：侧边栏实时显示哪些 session 正在运行，无需轮询。

**annovibe 已有基础**：
- `rpc-manager.ts` 已有 `subscribeRunningSessions()` / `notifyRunningChange()` / `getRunningRpcSessionIds()`
- `GET /api/sessions` 已返回 `runningSessionIds`

**需新增**：

```
app/api/agent/running/events/route.ts   (新增 SSE 端点)
```

**实现要点**（直接借鉴 pi-web）：

```typescript
// GET /api/agent/running/events
// SSE 推送 { type: "running", runningSessionIds: [...] }
// 订阅 subscribeRunningSessions，session 启动/停止时自动推送
// 30s 心跳保持连接
```

**前端适配**：
- `SessionSidebar.tsx` 订阅 `/api/agent/running/events` SSE，本地维护 `runningSessionIds` set
- 已有 `runningSessionIds` 通过 props 传入，改为本地 SSE 订阅可消除轮询开销

**工作量**：小（1 个新文件 + 前端小幅修改）

---

#### 2.2 插件管理 (`/api/plugins` + `PluginsConfig.tsx`)

**目标**：让用户通过 UI 安装/移除/更新/启用/禁用 pi 包插件（extensions/skills/prompts/themes）。

**pi-web 已有实现**（可直接参考复制）：
- `app/api/plugins/route.ts` — GET (列表) + POST (install/remove/update/disable/enable)
- `components/PluginsConfig.tsx` — UI 组件
- `lib/api-types.ts` — Plugin 类型定义

**需新增**：
```
app/api/plugins/route.ts                  (新增)
components/PluginsConfig.tsx               (新增)
lib/api-types.ts                           (补充 Plugin 类型)
```

**注册观**：
- `DefaultPackageManager` 是 pi SDK 内置的，无需额外依赖
- `SettingsManager` 已有全局/项目两级 packages 配置
- 插件安装走 `npm install`，网络操作，需要 loading + 错误提示

**工作量**：中（2-3 个新文件，可直接参考 pi-web 代码）

---

#### 2.3 Skills 更新管理 (`/api/skills/update` + `skill-lock.ts`)

**目标**：让用户知道已安装的 skill 是否有更新，支持一键更新。

**pi-web 已有实现**：
- `lib/skill-lock.ts` — 读取 `.skill-lock.json` 判断安装来源和版本
- `lib/skill-updates.ts` — 调用 `npx skills add` 检查更新
- `app/api/skills/update/route.ts` — 执行更新
- `app/api/skills/check/route.ts` — 仅检查不执行

**annovibe 已有基础**：
- `app/api/skills/route.ts` — GET 列表 + PATCH toggle
- `app/api/skills/search/route.ts` — 搜索
- `app/api/skills/install/route.ts` — 安装

**需新增**：
```
lib/skill-lock.ts                         (新增)
lib/skill-updates.ts                      (新增)
app/api/skills/check/route.ts             (新增)
app/api/skills/update/route.ts            (新增)
```

**工作量**：中（可直接参考 pi-web 代码，与现有 skills API 整合）

---

#### 2.4 Session 导出 HTML (`/api/sessions/[id]/export`)

**目标**：将会话导出为可分享的 HTML 文件。

**pi-web 实现**：
- 使用 pi SDK 的 export 辅助函数
- 递归树转迭代以避免深层 session 栈溢出

**需新增**：
```
app/api/sessions/[id]/export/route.ts     (新增)
```

**工作量**：小（pi 提供 export helper，只需包一层 API）

---

### 阶段 3：可选项 🟢

#### 3.1 Auth UI 集成

pi 0.82.0 新增 OpenRouter/Kimi Code 的 OAuth 登录。annovibe 已有 `app/api/auth/*` 部分实现，可参考 pi-web 的 `ModelsConfig.tsx` 中的 auth 集成做完善。

**工作量**：中

#### 3.2 流式 Bash 输出展示

pi 0.82.0 新增 `bash_execution_update` 流式事件。annovibe 的 `MessageView.tsx` 可订阅这些事件实现实时 bash 输出（类似终端效果）。

**工作量**：小（新增事件类型处理 + UI 展示）

#### 3.3 Worktree 集成

pi-web 的 `worktree.ts` + `/api/worktrees` 支持 git worktree 管理和 session 跨 repo 分组。

**annovibe 关注度**：低（annovibe 用户更关注生物信息分析流程，worktree 需求较少）

#### 3.4 Draft Store

pi-web 有本地草稿持久化。annovibe 当前没有草稿功能。

**工作量**：小但优先级低

---

## 三、实施顺序与依赖

```
Phase 1: Pi 升级 (必须)
  └→ 1.1 ModelRuntime 适配 ← 阻断后续所有
  └→ 1.2 验证基础功能

Phase 2: 核心特性
  ├─ 2.1 Running Sessions SSE (独立，无依赖)
  ├─ 2.2 插件管理 (独立，无依赖)
  ├─ 2.3 Skills 更新管理 (依赖 2.2 的 skill-lock)
  └─ 2.4 Session 导出 (独立)

Phase 3: 可选项
  ├─ 3.1 Auth UI
  ├─ 3.2 流式 Bash
  ├─ 3.3 Worktree
  └─ 3.4 Draft Store
```

**推荐优先执行顺序**：1.1 → 1.2 → 2.1 → 2.2 → 2.4 → 2.3

---

## 四、风险与注意事项

### 4.1 Breaking Change 风险

- `ModelRuntime.create()` 需要 `CredentialStore`，需研究 pi 0.82.x 的凭证存储机制
- 如果 annovibe 有自定义 provider/model，需验证兼容性
- `getAvailableThinkingLevels` RPC 命令在 0.81.0 新增，可能需要适配

### 4.2 兼容性验证

- 升级后需验证：模型切换、thinking level 切换、tool 预设切换
- compaction 相关事件可能有新的类型名
- 测试项目必须有活跃的 agent session 做端到端测试

### 4.3 代码冲突

- `rpc-manager.ts` 在 annovibe 中有大量自定义逻辑（prompt 构建、kernel state、plan mode 等），升级时需仔细合并
- pi-web 的 `rpc-manager.ts` 结构与 annovibe 高度相似但细节不同，可直接 diff 参考

---

## 五、annovibe 独有特性（升级后保留）

以下特性是 annovibe 独有的，升级过程中不能丢失：

| 特性 | 涉及文件 | 注意事项 |
|------|---------|---------|
| Workbench (kernel 分析) | `rpc-manager.ts` plot/generativeUI prompt 构建 | ModelRuntime 升级时保持 prompt 逻辑不变 |
| Plan Mode | `plan-mode.ts`, `plan-mode-extension.ts` | Extension 注册在 `startRpcSession` 中 |
| Goal Mode | `goal-mode-extension.ts` | 同上 |
| Subagent Panel | `SubagentPanel.tsx` | 前端组件，不受影响 |
| Generative UI (widget) | `widget-prompt.ts`, `widget-guidelines.ts` | 系统 prompt 修改逻辑保持 |
| Image/Document 附件 | `handleSend` 中 image/document 处理 | 前端逻辑，不受影响 |
| AnnoVibe Settings | `annovibe-settings.ts` | `generativeUI` 等设置保持不变 |
| 文件上下文 | `useAgentSession.ts` fileContext | 前端逻辑 |
| IM Channel | `im/system-prompt.ts` | 独立模块 |

---

## 六、预估工作量

| 阶段 | 工作项 | 预估时间 | 风险 |
|------|--------|---------|------|
| 1.1 | ModelRuntime 适配 | 4-6h | 🔴 高 |
| 1.2 | 验证基础功能 | 2-3h | 🟡 中 |
| 2.1 | Running Sessions SSE | 1-2h | 🟢 低 |
| 2.2 | 插件管理 | 3-4h | 🟢 低 |
| 2.3 | Skills 更新管理 | 2-3h | 🟢 低 |
| 2.4 | Session 导出 | 1h | 🟢 低 |
| 3.x | 可选特性 | 2-6h | 🟢 低 |

**总计**: 核心阶段 15-22h，全部阶段 20-28h
