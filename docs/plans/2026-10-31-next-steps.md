# 下一步规划（2026-10-31，基线 0.8.163）

> 目的：把「接下来该做什么、按什么顺序做、每包的边界与验收」写死，供后续 session 直接执行。
> 本文**不是**路线图：做完一个包就删掉对应小节，剩余债务仍以 `docs/tech-debt.md` 为唯一来源。
> 与 `docs/tech-debt.md` 的关系：本文只负责**排期与施工细节**，债务条目的「现状 / 触发条件 / 验收」不在这里重复。

---

## 1. 当前基线（2026-10-31 实测；历史快照，当前基线见 `docs/NEXT-SESSION-HANDOFF.md`）

| 项 | 值 |
|---|---|
| 版本 / 分支 | `0.8.163`，`main` == `origin/main`，工作区干净 |
| 门禁 | `npm test` **613** · `npm run test:api` **62** · `npm run smoke:ui` **43**（`--many 300` **46**） |
| 静态检查 | `tsc --noEmit` / `npm run lint` 均 0 |
| 审计 | `node scripts/audit-prod.mjs` 绿（1 条 minimatch 白名单）；全量 `--include=dev` = **28 项 = 0C/2H/18M/8L** |
| 巨型模块 | `ModelsConfig` 2569 · `useAgentSession` 2283 · `ChatInput` 2253 · `rpc-manager` 1938 · `SessionSidebar` 1450 |
| 已知缺口 | 无「现在必须做」项；余下见 `docs/tech-debt.md` §1/§3/§4/§8 |

---

## 2. 决策原则

1. **触发式债务不提前做**：拆分、补冒烟都要绑定一次**功能性**改动，避免为了行数/覆盖率在热区制造冲突。
2. **每个工作包一个可独立回滚的提交**；发版节奏见 §8。
3. **先有断言再改行为**：改 SDK 用法、改会话文件、改凭据语义时，先把可观测契约钉进 `test:api` / `smoke:ui`。
4. **不新开 roadmap**：新债直接写进 `docs/tech-debt.md`。
5. **生产构建只在 `/tmp` 副本里跑**（`rsync` + symlink `node_modules`），开发工作区禁止 `next build`。

---

## 3. 推荐路线

```
N1  modelOverrides 编辑（真实功能缺口）
 ├─ N1a 先抽 ModelsConfigTree（债务 §1 的「首步」）
 └─ N1b 再加 modelOverrides 编辑（含 headers 墓碑）
N2  ui-smoke 第二步：fork / branch 浏览器版（债务 §3 的第一批）
N3  会话 header 物化统一（债务 §8，可与 N1 合并成一次提交）
```

**为什么从 N1 开始**：`modelOverrides` 是 SDK 明确提供的「深合并覆盖」机制
（`models[]` 重声明会**整体替换**内置目录条目，`modelOverrides` 才是补字段的正确方式），
而编辑器里**完全没有 UI**（`components/ModelsConfig.tsx:132` 只有类型声明），用户只能手改 JSON。
这既是一个真实功能缺口，又天然满足债务 §1 的「下次功能性触碰时顺手拆」前提。

**N2 为什么排在后面**：它只改测试与 fixture，不产生用户价值；放在 N1 之后可以先借 N1 的
`ModelsConfig` 拆分经验，再决定浏览器版分支断言是否值得做（L 成本）。

---

## 4. N1：modelOverrides 编辑 + ModelsConfigTree 抽取

### 4.1 背景与现状

- `models.json` 的 `provider.modelOverrides[<modelId>]` 是**对象簿**（id → override），语义是
  「在 catalog / `models[]` 结果之上逐字段覆盖」；`models[]` 是整体替换，两者不能混用。
- 服务端**已经全部支持**：
  - 读取脱敏：`lib/models-config-secrets.ts` 的 `redactModelsConfigSecrets()` 覆盖 `modelOverrides[]` 的 `headers`；
  - 写入合并：`mergeModelsConfigSecrets()` 支持 `headersRemoved` 的 `kind: "modelOverride"`；
  - 落盘归一化：`lib/models-config-sanitize.ts` **刻意不动** `modelOverrides`（补默认值会变成重定义）。
- 缺的只有 UI：`ProviderDetail` 里没有 `modelOverrides` 区块，用户只能手改 JSON。

### 4.2 N1a：抽 `ModelsConfigTree`（先做，纯搬迁）— ✅ 0.8.164 已完成

**边界**（来自 `docs/component-split-plan.md` §4）：

- 新文件 `components/ModelsConfigTree.tsx`：左栏树（OAuth 订阅 / API-key provider / 自定义 provider /
  provider 下的 model 行 / 「Add provider」入口）的**纯展示组件**。
- 树的状态仍留在 `ModelsConfig`（`selection`、`expanded`、`freshProviderNames` 等），只把 JSX 移出去；
  props 显式列全，禁止把整个 `config` 对象透传进树里（避免下一次再长出隐式依赖）。
- **不允许**在这一步改任何行为、改任何 className、改任何点击路径。

**验收**：

- `smoke:ui` 里 ModelsConfig 相关的**五条**断言全绿且条数不变（43）：`settings has a Models tab`、
  `models config lists provider alpha`、`models config lists provider beta`、`provider detail opens`
  （正文含 `alpha-fast`）、`saved provider header shows the 已保存，留空保持不变 placeholder`；
- `tsc` / `lint` 0 新增警告；`npm test` 613 不变；
- `git diff` 里 `ModelsConfig.tsx` 只减不增逻辑（允许少量 import/类型迁移）。

**回滚**：单文件回退（`git revert` 该提交即可，无数据/无 API 影响）。

### 4.3 N1b：modelOverrides 编辑 — ✅ 0.8.165 已完成

**交互（最小可用，不做成第二套表单）**：

在 `ProviderDetail` 里新增一个折叠区「模型覆盖（modelOverrides）」，默认收起，已有条目时展开：

- 列表：每个 `modelId` 一行，显示 `id` + 覆盖了哪些字段（`api` / `reasoning` / thinking 档位 / limits /
  headers 的数量），右侧「删除」；
- 「+ 添加覆盖」：输入 `modelId`（必须非空、与现有 key 去重），新增一个空覆盖；
- 选中一条后展开详情，复用现有控件：
  - `API override`（`Select`，与 model 详情同一个 `API_OPTIONS`）；
  - `Reasoning / thinking`（`Check`，写显式 `false`，复用 `reasoningValueFor`）；
  - `Thinking level map`（复用 `ThinkingLevelMapEditor`）；
  - `Context window` / `Max output tokens`（`NumInput`）；
  - `Headers`（复用 `HeaderRowsEditor`，`configured` 传 false，`onRemoved` 记 `kind: "modelOverride"` 的墓碑）。
- **不提供**的字段：`cost`（避免与 `models[]` 的价格语义混淆）、`compat`（手改 JSON 更清楚）。

**契约（服务端已实现，前端按此发送）**：

```jsonc
PUT /api/models-config
{
  "providers": { "p": { "modelOverrides": { "m": { "api": "…", "reasoning": false, "headers": { "X-Tenant": "" } } } } },
  "headersRemoved": [ { "provider": "p", "kind": "modelOverride", "modelId": "m", "names": ["Authorization"] } ]
}
```

- 空 `apiKey` / 空 header 值 = 沿用磁盘值（写-only 语义），**不要**在前端把空值当删除；
- 删除整条 override = 从 `modelOverrides` 里移除该 key（不需要墓碑，墓碑只用于 headers 里的单个名字）。

**N1b 前置（审稿发现，务必先做）**：前端**还发不出** `kind: "modelOverride"` ——
`lib/models-config-header-draft.ts` 的 `HeaderRemoval` 没有 `kind` 字段、`addHeaderRemoval()` 没有 kind 形参，
`headerRemovalPayload()` 判断「用户又手打回来了吗」时只看 `models[]`，`blankSecretsForBaseline()` 也不看
`modelOverrides`。所以 N1b 的第一个 batch 必须先补这四个点（服务端已支持，只缺前端管线）。

**测试**：

- 纯逻辑（若新增 helper）放 `lib/` 并配 `*.test.mjs`：例如
  `lib/models-config-overrides.ts` 的 `addOverride(map, id)` / `removeOverride(map, id)` /
  `overrideSummary(entry)`，覆盖空 id、重复 id、非对象输入；
- `smoke:ui` 可选加一条只读断言（打开折叠区、已有 override 时行可见）。**不要**在 smoke 里做写操作
  （会 PUT 到 fixture 的 models.json，污染后续断言）。
- `test:api` 不涉及这一层；`lib/models-config-secrets.test.mjs` 已有 `headersRemoved` 的
  `kind: "modelOverride"` 单测（读脱敏 + 墓碑删除 + 空值沿用），**不要重复写**。

**验收**：

- 打开编辑器 → 添加 override → 填 `api` / `contextWindow` → 保存 → 重新打开，值仍在；
- 给 override 配 `headers` 后保存 → GET 拿到的值是 `""`、`headersConfigured` 为真；
- 删除 override 里的一条 header 行 → 保存 → 磁盘上该 header 消失（墓碑生效），override 条目本身保留；
- `npm test` 只增不减；`smoke:ui` 43（或 +1）；`test:api` 62 不变。

**风险**：`modelOverrides` 与 `models[]` 同 id 时的优先级由 SDK 决定（override 后应用）。
UI 上要在折叠区标题旁写一句「覆盖在 `models[]` 与内置目录之后应用」，避免用户误以为同名 `models[]` 会被修改。

### 4.4 执行编排（建议）

| Batch | 内容 | 文件所有权 |
|---|---|---|
| B1 | N1a 抽 `ModelsConfigTree` | `components/ModelsConfig.tsx`、新增 `components/ModelsConfigTree.tsx` |
| B2 | N1b 覆盖编辑 + 纯逻辑 helper | `components/ModelsConfig.tsx`、新增 `lib/models-config-overrides.ts(.test.mjs)` |
| B3 | 审核（2 个 reviewer：正确性 / 安全与一致性） | 只读 |

- B1、B2 串行（同一文件）；B1 合并前必须 `smoke:ui` 绿。
- B2 之后若 `ModelsConfig` 仍 > 2400 行，**不要**继续拆——留给 §1 的下一次触发。

---

## 5. N2：ui-smoke 第二步（fork / branch 浏览器版）— ✅ 2026-11-01 已完成（脚本改动，不发版）

**前提**：债务 §3 说「下次动 `MessageView` / `BranchNavigator` 时补」。如果 N1 没有碰到这些组件，
本包可以只做**测试与 fixture**，不动产品代码。

**做法**：

1. `scripts/ui-fixture.sh` 播种一个**带对话**的会话（user + assistant + 两个共享 parent 的 assistant 叶子），
   格式按 AGENTS「Pi Session File Format」，`entryIds` 对齐由 `lib/session-tail.ts` 的规则决定；
2. `smoke:ui`：
   - fork：右键/按钮触发 `window.confirm` → `page.on("dialog", d => d.accept())` → 断言侧栏出现新会话，
     且 `GET /api/sessions?cwd=` 的数量 +1；
   - branch：走 `BranchNavigator`（在右栏 Tools 面板里，需要先开右栏再切 tab），切换后断言正文变化；
3. fixture 里的会话不要用 `deferPrompt`（fork 需要有 entryId）。

**验收**：`smoke:ui` 43 → 45；连续跑两次都绿；不引入真实模型调用/凭据。

**风险**：侧栏刷新与 SSE 时序不稳 → 断言尽量用 API 计数而不是 DOM 文本。

---

## 6. N3：会话 header 物化统一（债务 §8）— ✅ 2026-11-02 已完成（0.8.167，`bc9c037`）

**实际做法**（与下面的原计划略有出入，以这里为准）：helper 落在**新模块** `lib/session-header-file.ts`
（`materializeSessionHeader(path, header)`：递归建父目录 + 单行 JSONL + `flag: "wx"`），而不是写在
`lib/rpc-manager.ts` 里——因为 `npm test` 只跑 `lib/**/*.test.mjs`，helper 必须能脱离 SDK 用纯 node 导入。
调用点原本以为只有两处，实现时审稿发现**第三处**：`app/api/agent/new/route.ts` 的 `parentSessionId` 分支
（同样是 `writeFileSync(..., "utf8")` 的 `w` 语义），一并统一。`openOrCreateSessionManager()` 保留
`existsSync` 快路径，只是末尾那步改成 helper（于是 TOCTOU 窗口内从不截断变成抛 `EEXIST`）。

**验收（已过）**：`test:api` 68/68（18k–18m + 新建会话路径，含 `parentSessionId` 分支的一次性探针）；
新单测 `lib/session-header-file.test.mjs`（3 条：单行 JSONL + 递归建目录、`EEXIST` 且第一次内容一字不变、
`parentSession`/`id`/`version` 原样落盘）；`npm test` 630 → **633**。

**原计划（保留作历史）**：`lib/rpc-manager.ts` 里抽 `materializeHeaderOnce(path, header)`（`flag: "wx"`），
`case "fork"` 与 `openOrCreateSessionManager()` 都用它；`openOrCreateSessionManager` 的
「`existsSync` 后 `w`」改成「先试 `open()`，否则 `wx` 物化」。

**验收**：`test:api` 18k–18m 仍绿；新建会话路径仍绿；新增单测证明「文件已存在时抛错而不是截断」。
**可以并入 N1 的提交**（同一 `lib/rpc-manager.ts`），但验收要单独跑。

---

## 7. 明确不做

- 不为了行数单独拆 `ChatInput` / `useAgentSession` / `SessionSidebar`（等 §1 的触发）。
- 不做 models.dev 价格目录（产品决定）。
- 不做 Aria 金标快照全集。
- 不在冒烟里引入真实模型/真实凭据。
- 不升 `mermaid` 大版本、不给 `minimatch` 加顶层 `overrides`。

---

## 8. 发版节奏

| 工作包 | 是否改发布产物 | 发版 |
|---|---|---|
| N1a（纯组件搬迁） | 是（client bundle 变化） | 单独一版（建议 `0.8.164`） |
| N1b（新功能） | 是 | 单独一版（建议 `0.8.165`） |
| N2（只改 `scripts/`） | 否（`scripts/` 不进包） | **不 bump**，普通 `test:` 提交；门禁数变化要同 commit 更新 primer/handoff/AGENTS |
| N3（`rpc-manager`） | 是 | 可并入 N1b 的版本，或单独 `0.8.166` |

每版发版前固定执行：

```bash
node_modules/.bin/tsc --noEmit
npm test
npm run lint
node scripts/audit-prod.mjs
# 生产构建 + 两条 E2E：在 /tmp 副本里 rsync + ln -s node_modules
npm run build && npm run test:api
# 起服务 + ui-fixture + smoke:ui（含 --many 300 一次）
```

发版流程按 `annovibe-release` skill：CHANGELOG → `release.sh` → 观察三条 CI → 等 npm dist-tag。

---

## 9. 季度审计 playbook（下一次：2027-01-31 前后）

```bash
env -u NODE_ENV npm audit --include=dev            # 本机默认导出 NODE_ENV=production
env -u NODE_ENV node scripts/audit-prod.mjs
```

- 在 `docs/tech-debt.md` §4 的复核表追加一行「日期 / 命令 / 结果 / 处置」；
- 只在「无 fix available 且是传递依赖」时才加白名单条目，且必须写原因与**明确的复审触发条件**；
- 升级任何随 `.next` 发布的 devDependency 后，必须重跑生产构建 + `smoke:ui`（mermaid / PDF / markdown 都在链上）。

---

## 10. 验证矩阵（每个工作包都要过）

| 检查 | 命令 | 期望 |
|---|---|---|
| 类型 | `node_modules/.bin/tsc --noEmit` | exit 0 |
| 单测 | `npm test` | 613 起，只增不减 |
| 静态 | `npm run lint` | 0 error / 0 warning |
| 审计 | `node scripts/audit-prod.mjs` | 通过（白名单不扩大） |
| API | `/tmp` 副本内 `npm run build && npm run test:api` | 62/62（N2 后按新数） |
| 浏览器 | `/tmp` 副本内 `smoke:ui`（含 `--many 300` 一次） | 43/43、46/46（N2 后按新数） |
| 发版 | 三条 CI（secret-scan / release-preflight / npm-publish）+ `npm view … dist-tags` | 全绿且 `latest` 指向新版本 |

---

## 11. 触发式债务的执行手册（不排期，但触发时要照做）

### §1 拆分 ModelsConfig / ChatInput / useAgentSession
- 触发：对其中任一文件做**功能性**改动。
- 首步只抽 `ModelsConfigTree`（N1a 就是范例）；`ChatInput` / `useAgentSession` 先做 props 穿透收敛。
- 禁止：为行数单独立项、按行数切 `switch`、拆 `handleAgentEvent`。

### §3 ui-smoke 第二步
- 触发：动 `MessageView` / `BranchNavigator` / `ProjectTrustBanner` / `SessionMediaContext`。
- 一次只补一条；`deferred media` 优先钉在 api 层。

### §8 header 物化 flag 统一
- 触发：动 `openOrCreateSessionManager()` 或 fork 空会话分支。
- 必须保留 `wx`（不覆盖已有会话），并用 `test:api` 18k–18m 验证。

---

## 12. 风险与回退总表

| 工作包 | 主要风险 | 回退 |
|---|---|---|
| N1a 抽树 | 无意改行为（点击/选中/滚动） | 单文件 revert；`smoke:ui` 是唯一回归网 |
| N1b 覆盖编辑 | 凭据往返被破坏（空值当删除、墓碑误发） | revert 该提交；`lib/models-config-secrets.test.mjs` 已覆盖往返 |
| N2 冒烟 | 时序抖动导致 CI 红 | 断言改用 API 计数；必要时先 `test.skip` 单条并记债务 |
| N3 物化统一 | 覆写已有会话文件 | 保留 `wx`；新增「文件已存在必须抛错」单测；`test:api` 18k–18m |

---

## 13. 完成定义（DoD）

一个工作包只有在以下全部成立时才算完成：

1. 代码/文档改动**单次提交**、可独立回滚；
2. §10 的验证矩阵全过（发版包还要三条 CI 绿）；
3. 若改了脚本断言数：`AGENTS.md` / `docs/prompts/00-context-primer.md` /
   `docs/NEXT-SESSION-HANDOFF.md` 的计数**同一提交**更新；
4. 若关闭了 `docs/tech-debt.md` 的条目：该条目移入「已经落地、不要重复做的项」，并写清版本；
5. 若引入了新的已知限制：写进 `docs/tech-debt.md`（带触发条件与验收），不留在聊天记录里。
