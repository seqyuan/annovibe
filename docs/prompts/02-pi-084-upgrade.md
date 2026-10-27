> 状态：**已完成**（0.8.136），后续又升到 pi 1.4.0（0.8.140，见 `docs/pi-1.4-upgrade-notes.md`）。仅作回溯参考。

# 任务：pi SDK 0.80.2 → 0.84.2 完整升级

工作目录：`/Volumes/data/github/seqyuan/annovibe`

先读：

- `AGENTS.md`
- `docs/NEXT-SESSION-HANDOFF.md`
- `docs/roadmap-pi-web-alignment-v2.md`（Phase 4）
- `docs/adr/0001`–`0003`
- `lib/rpc-manager.ts`
- `lib/session-reader.ts`
- `lib/agent-event-wire.ts`
- `lib/streaming-message.ts`
- `app/api/models/route.ts`
- `app/api/auth/**`
- `lib/provider-listing*.ts`（注意拼写：`provider-listing`）

参考实现：`/Volumes/process/tmp/agents/pi-web`（0.84.2）。优先阅读：

- `lib/rpc-manager.ts`
- `lib/model-scope.ts`
- `lib/models-cache.ts`
- `lib/provider-listing.ts`
- `lib/provider-listing-runtime.ts`
- `lib/provider-credential-store.ts`
- `app/api/models/route.ts`
- `app/api/auth/all-providers/route.ts`
- `app/api/auth/providers/route.ts`
- `app/api/auth/api-key/[provider]/route.ts`
- `app/api/auth/login/[provider]/route.ts`
- `app/api/auth/logout/[provider]/route.ts`
- `lib/session-reader.ts`（`buildContextEntries`）

## 目标

把三个 pi 包从 `0.80.2` 升级到 `0.84.2`，并保持 AnnoVibe 现有功能：

- 流式对话、工具调用、thinking、fork / navigate_tree
- 模型列表、默认模型、thinking 档位、enabledModels
- API key / OAuth 登录、登出、provider 列表
- extension UI、动态斜杠命令、plugins
- 项目信任、文件边界、延迟 payload、shell、导出

## 强制工作方式

1. **先建分支**：

```bash
git switch -c feat/pi-084-upgrade
```

2. 按下面的子阶段推进。每个子阶段结束都要跑：

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test
```

3. 如果某一步无法完成（尤其是 OAuth 登录映射），**停止并报告**，不要强行合并到 `main`。
4. 不要 bump 版本、不要发版、不要提交 commit，除非用户明确要求。
5. 不要运行 `next build`（日常开发）；升级后可以用 `npm run dev` 在独立端口做冒烟测试。

---

## 子阶段 1：升级依赖并盘点编译错误

```bash
npm install \
  @earendil-works/pi-agent-core@0.84.2 \
  @earendil-works/pi-ai@0.84.2 \
  @earendil-works/pi-coding-agent@0.84.2

# 只有实现 extension custom UI 时才需要：
# npm install @earendil-works/pi-tui@0.84.2
```

然后：

```bash
node_modules/.bin/tsc --noEmit
```

把错误按模块分类，不要立刻乱改。预期错误集中在：

- `AuthStorage` / `ModelRegistry`
- `createAgentSessionServices` 参数
- `ModelRegistry.find` / `getAvailable`
- auth routes
- `agent_settled` / 事件类型
- 扩展类型

---

## 子阶段 2：模型层迁移

### 2.1 `lib/pi-types.ts`

新增/调整：

```ts
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

export interface AgentSessionLike {
  readonly modelRuntime: ModelRuntime;
  // ...
  readonly promptTemplates?: ReadonlyArray<{ name: string; description?: string }>;
  readonly resourceLoader?: {
    getSkills?(): { skills: Array<{ name: string; description?: string; disableModelInvocation?: boolean }> };
  };
  // agent_settled 等事件类型由 SDK 提供
}
```

移除对 `ModelRegistryLike` 的依赖，或改成 `ModelRuntime`。

### 2.2 `lib/rpc-manager.ts`

```ts
// 之前
const services = await createAgentSessionServices({
  cwd, agentDir, settingsManager,
  modelRegistry,
  resourceLoaderOptions: { ... },
});

// 之后
const modelRuntime = await ModelRuntime.create();
const services = await createAgentSessionServices({
  cwd, agentDir, settingsManager, modelRuntime,
  resourceLoaderOptions: { ... },
  ...(trustReloadOptions ? { resourceLoaderReloadOptions: trustReloadOptions } : {}),
});
```

- `services.modelRuntime` 替代 `services.modelRegistry`
- `applyModelSelection`：

```ts
let model = this.inner.modelRuntime.getModel(provider, modelId);
if (!model) {
  await this.inner.modelRuntime.refresh({ allowNetwork: false });
  model = this.inner.modelRuntime.getModel(provider, modelId);
}
if (!model) throw new Error(`Model not found: ${provider}/${modelId}`);
await this.inner.setModel(model);
```

- `AgentSessionWrapper` 构造参数从 `ModelRegistryLike` 改为 `ModelRuntime`
- 去掉 `ModelRegistryLike`、`AuthStorage` 相关导入
- 启动时如果启用 `enabledModels`，用：

```ts
const patterns = settingsManager.getEnabledModels() ?? [];
const scope = await resolveModelScopeWithDiagnostics(patterns, modelRuntime);
const scopedModels = scope.scopedModels;
```

把 `scopedModels` 传给 `createAgentSessionFromServices({ services, sessionManager, scopedModels, ... })`。
没有 patterns 时留空/undefined。

### 2.3 `lib/session-reader.ts`

- 升级后 `buildContextEntries()` 从包根导出。
- 用 SDK 的 context entries 同时生成 `messages` 与 `entryIds`，替换手写路径映射。
- 保留：
  - compaction summary 转 user 消息
  - branch_summary 转 custom card
  - `deferThinking` / `deferToolResultImages`（在转换后应用 `lib/context-deferral.ts`）
- 删除本地 `isContextEntry` 手写逻辑（或保留为 fallback，但优先 SDK）。
- `hasDeferredBlocks` 逻辑不变。

### 2.4 `app/api/models/route.ts`

参考 pi-web：

```ts
const services = await createAgentSessionServices({
  cwd: process.cwd(),
  agentDir,
  // 不要传 modelRegistry / authStorage
});
const modelRuntime = services.modelRuntime;
const settings = services.settingsManager;
const patterns = settings.getEnabledModels();
const scope = await resolveModelScopeWithDiagnostics(patterns ?? [], modelRuntime);
const visible = patterns?.length ? scope.scopedModels.map((s) => s.model) : modelRuntime.getModels();
```

- 默认模型：
  - `settings.getDefaultProvider()` / `getDefaultModel()`
  - 如果不在 visible 中，回退到 visible[0]
- thinking levels：`getSupportedThinkingLevels(model)`
- 保留 v0.8.128 的 `models.json` thinking-level 回填，但要重新验证 0.84 的 provider 合并语义
- 保留 60s cache + `invalidateModelsCache()`

### 2.5 `lib/provider-listing.ts` / `provider-listing-runtime.ts`

- 直接用 `modelRuntime.getProviders()`：

```ts
modelRuntime.getProviders().map((provider) => ({
  id: provider.id,
  name: provider.name,
  hasApiKeyLogin: Boolean(provider.auth.apiKey),
  hasOAuth: Boolean(provider.auth.oauth),
  oauthName: provider.auth.oauth?.name,
  status: modelRuntime.getProviderAuthStatus(provider.id),
  credentialType, // 从 listCredentials() 获得
  modelCount: modelRuntime.getModels(provider.id).length,
}));
```

- `listCredentials()` 现在是 async。
- 保持能力驱动，不要按 provider id 硬编码。

---

## 子阶段 3：认证路由

### 3.1 Provider 列表

`app/api/auth/all-providers/route.ts` / `providers/route.ts`：

- `const modelRuntime = await ModelRuntime.create();`
- 用 `getProviders()` + `getProviderAuthStatus` + `listCredentials()`
- 保留 `lib/provider-listing.ts` 的输出结构（前端 ModelsConfig 依赖）

### 3.2 API key

`app/api/auth/api-key/[provider]/route.ts`：

- GET：`modelRuntime.getProviderAuthStatus(provider)`，`getProvider(provider)?.name`，`getModels(provider).length`
- POST：

```ts
const providerDef = modelRuntime.getProvider(provider);
const apiKeyAuth = providerDef?.auth.apiKey;
if (!apiKeyAuth?.login) throw new Error(`${provider} does not support API key login`);

let submitted = false;
const credential = await apiKeyAuth.login({
  signal: req.signal,
  notify: () => {},
  prompt: async (prompt) => {
    if (prompt.type === "select") {
      const option = prompt.options.find((o) => o.id === "api-key" || o.id === "bearer-token");
      if (option) return option.id;
      throw new Error(`${provider} requires interactive authentication setup`);
    }
    if (!submitted && prompt.type === "secret") {
      submitted = true;
      return apiKey.trim();
    }
    throw new Error(`${provider} requires additional authentication settings`);
  },
});
// 建议参考 pi-web 的 storeProviderCredential / removeStoredCredentialIfType
await storeProviderCredential(provider, credential);
invalidateModelsCache();
```

- DELETE：先比较 credential type，OAuth 凭据返回 409。
- 建议移植 pi-web 的 `lib/provider-credential-store.ts`（proper-lockfile + 0600）。

### 3.3 OAuth 登录

`app/api/auth/login/[provider]/route.ts`：

- `const modelRuntime = await ModelRuntime.create();`
- 检查 `modelRuntime.getProvider(provider)?.auth.oauth`
- 使用：

```ts
await modelRuntime.login(provider, "oauth", {
  signal: abort.signal,
  prompt: async (prompt) => {
    // prompt.type: text | secret | select | manual_code
    // 映射到现有 SSE: prompt_request / select_request
  },
  notify: (event) => {
    // event.type: auth_url | device_code | progress | info
    // 映射到现有 SSE: auth / device_code / progress
  },
});
```

- 保留现有手动 code 的 `globalThis.__piLoginCallbacks` 机制
- 成功后 `invalidateModelsCache()`
- 失败区分 cancelled / error

### 3.4 Logout

`app/api/auth/logout/[provider]/route.ts`：

```ts
const modelRuntime = await ModelRuntime.create();
await modelRuntime.logout(provider);
invalidateModelsCache();
```

---

## 子阶段 4：事件与会话

### 4.1 `message_update`

0.84 只发送 `assistantMessageEvent`。现有：

- `lib/agent-event-wire.ts` 已经投影为 delta-only
- `lib/streaming-message.ts` 已经组装

升级后**确认**：

- `message_start` 仍带完整 `message`
- `message_end` 仍带完整 `message`
- `toolcall_start/delta/end` 字段与 reducer 匹配
- `stream-session-manager` 的增量累积仍工作

不要重新引入 `message` / `partial` 到每个 delta。

### 4.2 `agent_settled`

0.84 新增。前端 `useAgentSession`：

- `agent_end` 后不要立刻把 UI 置为 idle
- `agent_settled` 才表示不会再有 retry / compaction / follow-up
- SSE 可在 `prompt_done` 后保留 30s grace window
- `agent_start` 取消关闭 timer

### 4.3 `get_available_thinking_levels`

可选：添加 RPC 命令，或在模型切换后刷新 thinking 档位。优先保持现有 `/api/models` 元数据来源。

### 4.4 `buildContextEntries`

见 2.3。升级后跑：

- 含 custom_message 的 session：Fork/Continue 目标正确
- 含 branch_summary 的 session：entryIds 对齐
- 含 compaction 的 session：摘要与 kept messages 顺序正确

---

## 子阶段 5：扩展与 TypeBox

- `bindExtensions` 顺序不变：wrapper 创建后、自定义 prompt 之前
- 重新验证 extension UI：status / widget / notify / confirm
- 0.83 TypeBox 1.3.7 移除了 `Type.Base`、`Type.Awaited`、`Value.Mutate` 等
  - 当前仓库未使用；升级后 `grep` 自定义 extension 再确认
- `setWidget` 的 component factory 类型可能变化；AnnoVibe 目前只支持 string[]，保持即可

---

## 子阶段 6：回归

### 自动

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test
```

### 手动（用临时 `PI_CODING_AGENT_DIR`，不要碰真实会话）

启动：

```bash
PI_CODING_AGENT_DIR=/tmp/annovibe-084-test \
  node_modules/.bin/next dev -p 30142
```

逐项验证：

1. `/api/models`：模型列表、默认模型、thinking levels
2. 模型切换、thinking 切换
3. API key 保存/删除
4. OAuth 登录（至少一个 provider，或手动 code）
5. 新建会话、prompt、流式输出、message_end
6. tool call 流式参数、tool 执行进度
7. fork / navigate_tree / branch summary
8. compaction
9. extension status/widget/dialog
10. `@` 文件、shell `!`/`!!`、延迟 thinking/图片
11. 项目信任、文件访问边界、session export、plugins

### 升级完成后的收尾

- 更新 `AGENTS.md` 中的 SDK 版本与 upgrade status
- 更新 `docs/roadmap-pi-web-alignment-v2.md`（Phase 4 状态）
- 在 `CHANGELOG.md` 加一条 **未发布** 或等用户要求发版时再加
- 报告：
  - 哪些 breaking change 处理了
  - 哪些 api/route 契约变了
  - 回归结果
  - 未解决风险

## 停止条件

遇到以下情况停止并报告，不要硬改：

- `ModelRuntime.login` 无法映射现有 OAuth SSE 协议
- 认证路由需要的 credential store 行为与现有 `auth.json` 不兼容
- `models.json` thinking-level 回填在 0.84 下语义不明
- 大量自定义 extension 依赖被移除的 API
- `tsc` 错误无法在合理范围内收敛

报告时给出：

- 当前分支
- 未通过的编译错误摘要
- 已完成的模块
- 建议的下一步
